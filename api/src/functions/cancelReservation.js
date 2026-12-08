const { app } = require("@azure/functions");
const { sql, getPool } = require("../sql");
const { getCurrentUser } = require("../auth");

app.http("cancelReservation", {
    methods: ["POST"],
    route: "reservations/{id}/cancel",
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

            const reservationId = Number(request.params.id);

            if (
                !Number.isInteger(reservationId) ||
                reservationId <= 0 ||
                reservationId > 2147483647
            ) {
                return {
                    status: 400,
                    jsonBody: {
                        error: "Invalid reservation ID."
                    }
                };
            }

            const pool = await getPool();

            const result = await pool.request()
                .input("id", sql.Int, reservationId)
                .input("userId", sql.Int, user.id)
                .query(`
                    SET NOCOUNT ON;

                    UPDATE dbo.bookings
                    SET status = 'cancelled',
                        hold_expires_at = NULL,
                        failure_reason = NULL
                    OUTPUT INSERTED.id AS reservation_id,
                           INSERTED.status
                    WHERE id = @id
                      AND user_id = @userId
                      AND (
                          (
                              status IN ('held', 'pending')
                              AND hold_expires_at > SYSUTCDATETIME()
                          )
                          OR status = 'demo_ready'
                      );
                `);

            if (result.recordset.length === 0) {
                return {
                    status: 409,
                    jsonBody: {
                        error: "Reservation cannot be cancelled."
                    }
                };
            }

            return {
                status: 200,
                jsonBody: {
                    success: true,
                    reservation_id: reservationId,
                    status: "cancelled",
                    message: "Local reservation cancelled."
                }
            };

        } catch (error) {
            context.error("Reservation cancellation failed.");

            return {
                status: 500,
                jsonBody: {
                    success: false,
                    error: "Unable to cancel reservation."
                }
            };
        }
    }
});
