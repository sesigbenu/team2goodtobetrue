const { sql, getPool } = require("./sql");

async function syncRoom(room) {
    const libcalId = Number(room.room_id);
    const capacity = Number(room.capacity);
    const name = String(room.room_name || "").trim();

    if (!Number.isInteger(libcalId) || libcalId <= 0 ||
        !Number.isInteger(capacity) || capacity <= 0 ||
        !name || name.length > 100) {
        throw new Error("Invalid room information.");
    }

    const pool = await getPool();

    const result = await pool.request()
        .input("libcalId", sql.Int, libcalId)
        .input("name", sql.NVarChar(100), name)
        .input("building", sql.NVarChar(100), "MCK")
        .input("capacity", sql.Int, capacity)
        .query(`
            SET QUOTED_IDENTIFIER ON;
            SET ANSI_NULLS ON;
            SET ANSI_PADDING ON;
            SET ANSI_WARNINGS ON;
            SET CONCAT_NULL_YIELDS_NULL ON;
            SET ARITHABORT ON;
            SET NUMERIC_ROUNDABORT OFF;
            SET XACT_ABORT ON;

            BEGIN TRANSACTION;

            UPDATE dbo.rooms WITH (UPDLOCK, HOLDLOCK)
            SET name = @name,
                building = @building,
                capacity = @capacity
            WHERE libcal_room_id = @libcalId;

            IF @@ROWCOUNT = 0
            BEGIN
                INSERT INTO dbo.rooms
                    (name, building, capacity, libcal_room_id)
                VALUES
                    (@name, @building, @capacity, @libcalId);
            END;

            SELECT id, name, building, capacity, libcal_room_id
            FROM dbo.rooms
            WHERE libcal_room_id = @libcalId;

            COMMIT TRANSACTION;
        `);

    return result.recordset[0];
}

async function syncRooms(rooms) {
    const results = [];

    for (const room of rooms) {
        results.push(await syncRoom(room));
    }

    return results;
}

module.exports = { syncRoom, syncRooms };
