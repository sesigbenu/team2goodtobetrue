const session = require("express-session");
const { sql, getPool } = require("./sql");

class SqlSessionStore extends session.Store {
    constructor(options = {}) {
        super();
        this.ttl = options.ttl || 24 * 60 * 60 * 1000;
    }

    getExpiry(sess) {
        const expires = sess.cookie?.expires
            ? new Date(sess.cookie.expires)
            : new Date(Date.now() + this.ttl);

        if (!Number.isFinite(expires.getTime())) {
            throw new Error("Invalid session expiration.");
        }

        return expires;
    }

    get(sid, callback) {
        (async () => {
            const pool = await getPool();

            const result = await pool.request()
                .input("sid", sql.NVarChar(255), sid)
                .query(`
                    SELECT session_data, expires_at
                    FROM dbo.web_sessions
                    WHERE sid = @sid
                      AND expires_at > SYSUTCDATETIME();
                `);

            const row = result.recordset[0];

            if (!row) return null;

            const data = JSON.parse(row.session_data);

            if (data.cookie) {
                data.cookie.expires =
                    new Date(row.expires_at).toISOString();
            }

            return data;
        })().then(
            value => callback(null, value),
            error => callback(error)
        );
    }

    set(sid, sess, callback = () => {}) {
        (async () => {
            const pool = await getPool();

            await pool.request()
                .input("sid", sql.NVarChar(255), sid)
                .input(
                    "data",
                    sql.NVarChar(sql.MAX),
                    JSON.stringify(sess)
                )
                .input(
                    "expires",
                    sql.DateTime2,
                    this.getExpiry(sess)
                )
                .query(`
                    SET XACT_ABORT ON;
                    BEGIN TRANSACTION;

                    UPDATE dbo.web_sessions
                    WITH (UPDLOCK, SERIALIZABLE)
                    SET session_data = @data,
                        expires_at = @expires
                    WHERE sid = @sid;

                    IF @@ROWCOUNT = 0
                    BEGIN
                        INSERT INTO dbo.web_sessions
                            (sid, session_data, expires_at)
                        VALUES
                            (@sid, @data, @expires);
                    END;

                    COMMIT TRANSACTION;
                `);
        })().then(
            () => callback(null),
            error => callback(error)
        );
    }

    destroy(sid, callback = () => {}) {
        (async () => {
            const pool = await getPool();

            await pool.request()
                .input("sid", sql.NVarChar(255), sid)
                .query(`
                    DELETE FROM dbo.web_sessions
                    WHERE sid = @sid;
                `);
        })().then(
            () => callback(null),
            error => callback(error)
        );
    }

    touch(sid, sess, callback = () => {}) {
        (async () => {
            const pool = await getPool();

            await pool.request()
                .input("sid", sql.NVarChar(255), sid)
                .input(
                    "expires",
                    sql.DateTime2,
                    this.getExpiry(sess)
                )
                .query(`
                    UPDATE dbo.web_sessions
                    SET expires_at = @expires,
                        session_data = JSON_MODIFY(
                            session_data,
                            '$.cookie.expires',
                            CONVERT(varchar(33), @expires, 126) + 'Z'
                        )
                    WHERE sid = @sid
                      AND expires_at > SYSUTCDATETIME();
                `);
        })().then(
            () => callback(null),
            error => callback(error)
        );
    }

    cleanupExpired() {
        return getPool().then(pool =>
            pool.request().query(`
                DELETE FROM dbo.web_sessions
                WHERE expires_at <= SYSUTCDATETIME();
            `)
        );
    }
}

module.exports = SqlSessionStore;
