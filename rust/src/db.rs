use rusqlite::{Connection, OptionalExtension, params};
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
}

#[derive(Debug, Clone)]
pub struct User {
    pub id: i64,
    pub name: String,
}

#[derive(Debug, Clone)]
pub struct UserRecord {
    pub id: i64,
    pub salt: String,
    pub hash: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct ItemRow {
    pub id: i64,
    pub body: String,
    pub attached: bool,
}

#[derive(Debug, Clone)]
pub struct ShareRow {
    pub item_id: i64,
    pub body: String,
    pub expires: i64,
    pub attached: bool,
}

impl Db {
    pub(crate) fn conn_lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap()
    }

    pub fn open(dir: &Path) -> Result<Self, rusqlite::Error> {
        std::fs::create_dir_all(dir).ok();
        let conn = Connection::open(dir.join("polka.sqlite"))?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS router_secret(owner INTEGER PRIMARY KEY, sealed BLOB NOT NULL);
             CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS shots(item INTEGER PRIMARY KEY, jpeg BLOB NOT NULL);
             CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT UNIQUE,salt TEXT,hash BLOB);
             CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER,expires INTEGER);
             CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY,expires INTEGER);
             CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY,uid INTEGER,body TEXT);
             CREATE TABLE IF NOT EXISTS shares(token TEXT PRIMARY KEY,item INTEGER NOT NULL,uid INTEGER NOT NULL,expires INTEGER NOT NULL);
             CREATE TRIGGER IF NOT EXISTS remove_shot AFTER DELETE ON items BEGIN DELETE FROM shots WHERE item=OLD.id; END;
             CREATE TRIGGER IF NOT EXISTS remove_share AFTER DELETE ON items BEGIN DELETE FROM shares WHERE item=OLD.id; END;",
        )?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn owner_exists(&self) -> Result<bool, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        let exists: Option<i64> = conn
            .query_row("SELECT id FROM users LIMIT 1", [], |r| r.get(0))
            .optional()?;
        Ok(exists.is_some())
    }

    pub fn user_by_session(&self, token: &str, now: i64) -> Result<Option<User>, rusqlite::Error> {
        if token.is_empty() {
            return Ok(None);
        }
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id,name FROM users JOIN sessions ON id=uid WHERE token=?1 AND expires>?2",
            params![token, now],
            |r| {
                Ok(User {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            },
        )
        .optional()
    }

    pub fn user_by_name(&self, name: &str) -> Result<Option<UserRecord>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id,salt,hash FROM users WHERE name=?1",
            params![name],
            |r| {
                Ok(UserRecord {
                    id: r.get(0)?,
                    salt: r.get(1)?,
                    hash: r.get(2)?,
                })
            },
        )
        .optional()
    }

    pub fn register_user(
        &self,
        name: &str,
        salt: &str,
        hash: &[u8],
        invite_code: &str,
        now: i64,
    ) -> Result<Result<i64, &'static str>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let res = (|| {
            let owner_exists: Option<i64> = conn
                .query_row("SELECT id FROM users LIMIT 1", [], |r| r.get(0))
                .optional()?;
            if owner_exists.is_some() {
                let deleted = conn.execute(
                    "DELETE FROM invites WHERE code=?1 AND expires>?2",
                    params![invite_code, now],
                )?;
                if deleted == 0 {
                    return Ok(Err("Нужно действующее приглашение владельца."));
                }
            }
            let taken: Option<i64> = conn
                .query_row("SELECT id FROM users WHERE name=?1", params![name], |r| r.get(0))
                .optional()?;
            if taken.is_some() {
                return Ok(Err("Логин уже занят"));
            }
            conn.execute(
                "INSERT INTO users(name,salt,hash) VALUES(?1,?2,?3)",
                params![name, salt, hash],
            )?;
            Ok(Ok(conn.last_insert_rowid()))
        })();
        match res {
            Ok(Ok(uid)) => {
                conn.execute_batch("COMMIT")?;
                Ok(Ok(uid))
            }
            Ok(Err(msg)) => {
                let _ = conn.execute_batch("ROLLBACK");
                Ok(Err(msg))
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    pub fn create_session(
        &self,
        old_token: &str,
        new_token: &str,
        uid: i64,
        now: i64,
        expires: i64,
    ) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM sessions WHERE expires<=?1 OR token=?2",
            params![now, old_token],
        )?;
        conn.execute(
            "INSERT INTO sessions VALUES(?1,?2,?3)",
            params![new_token, uid, expires],
        )?;
        Ok(())
    }

    pub fn delete_session(&self, token: &str) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM sessions WHERE token=?1", params![token])?;
        Ok(())
    }

    pub fn create_invite(&self, code: &str, expires: i64) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT INTO invites VALUES(?1,?2)", params![code, expires])?;
        Ok(())
    }

    pub fn list_items(&self, uid: i64) -> Result<Vec<ItemRow>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id,body,EXISTS(SELECT 1 FROM shots WHERE item=items.id) AS attached FROM items WHERE uid=?1 ORDER BY id DESC",
        )?;
        let rows = stmt.query_map(params![uid], |r| {
            Ok(ItemRow {
                id: r.get(0)?,
                body: r.get(1)?,
                attached: r.get::<_, i64>(2)? != 0,
            })
        })?;
        rows.collect()
    }

    pub fn save_item(
        &self,
        uid: i64,
        id: Option<i64>,
        json: &str,
        shot: Option<Option<&[u8]>>,
    ) -> Result<Option<i64>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let res = (|| {
            let item_id = match id {
                Some(existing_id) => {
                    let changed = conn.execute(
                        "UPDATE items SET body=?1 WHERE uid=?2 AND id=?3",
                        params![json, uid, existing_id],
                    )?;
                    if changed == 0 {
                        return Ok(None);
                    }
                    existing_id
                }
                None => {
                    conn.execute(
                        "INSERT INTO items(uid,body) VALUES(?1,?2)",
                        params![uid, json],
                    )?;
                    conn.last_insert_rowid()
                }
            };
            match shot {
                Some(Some(jpeg)) => {
                    conn.execute(
                        "INSERT OR REPLACE INTO shots VALUES(?1,?2)",
                        params![item_id, jpeg],
                    )?;
                }
                Some(None) => {
                    conn.execute("DELETE FROM shots WHERE item=?1", params![item_id])?;
                }
                None => {}
            }
            Ok(Some(item_id))
        })();
        match res {
            Ok(v) => {
                conn.execute_batch("COMMIT")?;
                Ok(v)
            }
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    pub fn delete_item(&self, uid: i64, id: i64) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM items WHERE id=?1 AND uid=?2",
            params![id, uid],
        )?;
        Ok(())
    }

    pub fn own_shot(&self, uid: i64, id: i64) -> Result<Option<Vec<u8>>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT jpeg FROM shots JOIN items ON items.id=shots.item WHERE items.uid=?1 AND shots.item=?2",
            params![uid, id],
            |r| r.get(0),
        )
        .optional()
    }

    pub fn create_share(
        &self,
        uid: i64,
        item_id: i64,
        token: &str,
        now: i64,
        expires: i64,
    ) -> Result<bool, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        let exists: Option<i64> = conn
            .query_row(
                "SELECT id FROM items WHERE id=?1 AND uid=?2",
                params![item_id, uid],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Ok(false);
        }
        conn.execute("DELETE FROM shares WHERE expires<=?1", params![now])?;
        conn.execute(
            "INSERT INTO shares(token,item,uid,expires) VALUES(?1,?2,?3,?4)",
            params![token, item_id, uid, expires],
        )?;
        Ok(true)
    }

    pub fn get_share(&self, token: &str, now: i64) -> Result<Option<ShareRow>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT items.id,items.body,shares.expires,EXISTS(SELECT 1 FROM shots WHERE item=items.id) AS attached FROM shares JOIN items ON items.id=shares.item AND items.uid=shares.uid WHERE shares.token=?1 AND shares.expires>?2",
            params![token, now],
            |r| {
                Ok(ShareRow {
                    item_id: r.get(0)?,
                    body: r.get(1)?,
                    expires: r.get(2)?,
                    attached: r.get::<_, i64>(3)? != 0,
                })
            },
        )
        .optional()
    }

    pub fn shot_by_item(&self, item_id: i64) -> Result<Option<Vec<u8>>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT jpeg FROM shots WHERE item=?1",
            params![item_id],
            |r| r.get(0),
        )
        .optional()
    }

    pub fn get_router_secret(&self) -> Result<Option<Vec<u8>>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT sealed FROM router_secret WHERE owner=1",
            [],
            |r| r.get(0),
        )
        .optional()
    }

    pub fn set_router_secret(&self, sealed: &[u8]) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute("INSERT OR REPLACE INTO router_secret VALUES(1,?1)", params![sealed])?;
        Ok(())
    }

    pub fn delete_router_secret(&self) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM router_secret WHERE owner=1", [])?;
        Ok(())
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<String>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.query_row("SELECT v FROM settings WHERE k=?1", params![key], |r| r.get(0))
            .optional()
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO settings VALUES(?1,?2)",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn delete_setting(&self, key: &str) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM settings WHERE k=?1", params![key])?;
        Ok(())
    }
}
