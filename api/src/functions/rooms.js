const { app } = require("@azure/functions");
const { callAutomation } = require("../automation");
const { syncRooms } = require("../roomSync");
const { sql, getPool } = require("../sql");
const { verifyProxyRequest } = require("../auth");

function toEasternTime(value) {
    if (!value || !/(Z|[+-]\d{2}:\d{2})$/.test(value)) {
        throw new Error("Invalid timestamp.");
    }

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        throw new Error("Invalid timestamp.");
    }

    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    });

    const parts = Object.fromEntries(
        formatter.formatToParts(date)
            .map(p => [p.type, p.value])
    );

    return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${parts.hour}:${parts.minute}`,
        second: parts.second
    };
}

app.http("rooms", {
    methods: ["GET"],
    route: "rooms",
    authLevel: "function",

    handler: async (request, context) => {
        try {
            const verified = await verifyProxyRequest(request);

            if (!verified) {
                return {
                    status: 401,
                    jsonBody: {
                        error: "Invalid or expired proxy authentication."
                    }
                };
            }
        } catch (error) {
            context.error("Proxy authentication failed.");

            return {
                status: 500,
                jsonBody: {
                    error: "Unable to verify request."
                }
            };
        }

        const start = request.query.get("start");
        const end = request.query.get("end");
        const capacity = Number(
            request.query.get("capacity") || "1"
        );
        const building = request.query.get("building");

        if (!start || !end) {
            return {
                status: 400,
                jsonBody: {
                    error: "Start and end times are required."
                }
            };
        }

        let startET;
        let endET;

        try {
            startET = toEasternTime(start);
            endET = toEasternTime(end);
        } catch (error) {
            return {
                status: 400,
                jsonBody: { error: "Invalid date or time." }
            };
        }

        const duration =
            (new Date(end) - new Date(start)) / 60000;

        if (
            startET.date !== endET.date ||
            duration <= 0 ||
            duration > 240 ||
            !["00", "30"].includes(startET.time.slice(-2)) ||
            !["00", "30"].includes(endET.time.slice(-2)) ||
            startET.second !== "00" ||
            endET.second !== "00" ||
            new Date(start).getUTCMilliseconds() !== 0 ||
            new Date(end).getUTCMilliseconds() !== 0 ||
            !Number.isInteger(capacity) ||
            capacity < 1
        ) {
            return {
                status: 400,
                jsonBody: {
                    error: "Invalid reservation window or capacity."
                }
            };
        }

        if (building && building !== "MCK") {
            return {
                status: 400,
                jsonBody: {
                    error: "Only McKeldin Library is currently supported."
                }
            };
        }

        try {
            // Step 1: Retrieve live LibCal availability.
            const result = await callAutomation("search", {
                date: startET.date,
                start_time: startET.time,
                end_time: endET.time,
                capacity: capacity
            });

            if (!result.success ||
                !Array.isArray(result.matching_rooms)) {
                return {
                    status: 502,
                    jsonBody: {
                        error: "Room availability search failed."
                    }
                };
            }

            if (result.matching_rooms.length === 0) {
                return {
                    status: 200,
                    jsonBody: []
                };
            }

            // Step 2: Synchronize rooms with Azure SQL.
            const syncedRooms = await syncRooms(
                result.matching_rooms
            );

            // Step 3: Find overlapping application bookings.
            const pool = await getPool();

            const conflicts = await pool.request()
                .input("start", sql.DateTime2, new Date(start))
                .input("end", sql.DateTime2, new Date(end))
                .query(`
                    SELECT DISTINCT room_id
                    FROM dbo.bookings
                    WHERE start_time < @end
                      AND end_time > @start
                      AND (
                          (status = 'confirmed' OR (status = 'pending' AND hold_expires_at > SYSUTCDATETIME()))
                          OR (
                              status = 'held'
                              AND hold_expires_at >
                                  SYSUTCDATETIME()
                          )
                      );
                `);

            const blockedRoomIds = new Set(
                conflicts.recordset.map(row => row.room_id)
            );

            // Step 4: Return available rooms using SQL IDs.
            const rooms = syncedRooms
                .filter(room => !blockedRoomIds.has(room.id))
                .map(room => ({
                    room_id: room.id,
                    libcal_room_id: room.libcal_room_id,
                    building: room.building,
                    room_number: room.name,
                    capacity: room.capacity,
                    room_type: "Study Room"
                }));

            context.log(
                `Search completed: ${rooms.length} available rooms.`
            );

            return {
                status: 200,
                jsonBody: rooms
            };

        } catch (error) {
            context.error("Room search or synchronization failed.");

            return {
                status: 502,
                jsonBody: {
                    error: "Unable to retrieve room availability."
                }
            };
        }
    }
});
