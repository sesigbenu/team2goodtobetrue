const { app } = require("@azure/functions");
const { sql, getPool } = require("../sql");
const { getCurrentUser } = require("../auth");

app.http("myReservations", {
    methods: ["GET"],
    route: "me/reservations",
    authLevel: "function",

    handler: async (request, context) => {
        try {
            const user = await getCurrentUser(request);

            if (!user) {
                return {
                    status: 401,
                    jsonBody: {
                        error: "Authentication required."
                    }
                };
            }

            const pool = await getPool();

            const result = await pool.request()
                .input("userId", sql.Int, user.id)
                .query(`
                    SET NOCOUNT ON;

                    UPDATE dbo.bookings
                    SET status = 'expired'
                    WHERE user_id = @userId
                      AND status = 'held'
                      AND hold_expires_at <= SYSUTCDATETIME();

                    UPDATE dbo.bookings
                    SET status = 'failed',
                        failure_reason = 'Processing window expired.',
                        hold_expires_at = NULL
                    WHERE user_id = @userId
                      AND status = 'pending'
                      AND hold_expires_at <= SYSUTCDATETIME();

                    SELECT
                        b.id AS reservation_id,
                        b.room_id,
                        r.building,
                        r.name AS room_number,
                        r.capacity,
                        b.start_time AS [start],
                        b.end_time AS [end],
                        b.status,
                        b.hold_expires_at,
                        b.created_at,
                        b.failure_reason
                    FROM dbo.bookings b
                    INNER JOIN dbo.rooms r
                        ON b.room_id = r.id
                    WHERE b.user_id = @userId
                    ORDER BY b.created_at DESC, b.id DESC;
                `);

            return {
                status: 200,
                headers: {
                    "Cache-Control": "no-store"
                },
                jsonBody: result.recordset
            };

        } catch (error) {
            context.error("Reservation history retrieval failed.");

            return {
                status: 500,
                jsonBody: {
                    error: "Unable to retrieve reservations."
                }
            };
        }
    }
});
