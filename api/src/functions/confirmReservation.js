const { app } = require("@azure/functions");
const { sql, getPool } = require("../sql");
const { getCurrentUser } = require("../auth");
const { callAutomation } = require("../automation");

function toEasternTime(value) {
    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    });

    const parts = Object.fromEntries(
        formatter.formatToParts(new Date(value))
            .map(p => [p.type, p.value])
    );

    return {
        date: `${parts.year}-${parts.month}-${parts.day}`,
        time: `${parts.hour}:${parts.minute}`
    };
}

app.http("confirmReservation", {
    methods: ["POST"],
    route: "reservations/{id}/confirm",
    authLevel: "function",

    handler: async (request, context) => {
        let pool;
        let reservationId;
        let user;
        let claimed = false;

        try {
            user = await getCurrentUser(request);

            if (!user) {
                return {
                    status: 401,
                    jsonBody: { error: "Authentication required." }
                };
            }

            reservationId = Number(request.params.id);

            if (!Number.isInteger(reservationId) ||
                reservationId <= 0 ||
                reservationId > 2147483647) {
                return {
                    status: 400,
                    jsonBody: { error: "Invalid reservation ID." }
                };
            }

            pool = await getPool();

            const result = await pool.request()
                .input("id", sql.Int, reservationId)
                .input("userId", sql.Int, user.id)
                .query(`
                    SET NOCOUNT ON;
                    SET XACT_ABORT ON;

                    BEGIN TRANSACTION;

                    UPDATE b
                    SET status = 'pending',
                        hold_expires_at = DATEADD(
                            SECOND, 180, SYSUTCDATETIME()
                        )
                    FROM dbo.bookings b
                    INNER JOIN dbo.rooms r
                        ON r.id = b.room_id
                    WHERE b.id = @id
                      AND b.user_id = @userId
                      AND b.status = 'held'
                      AND b.hold_expires_at > SYSUTCDATETIME()
                      AND b.start_time > SYSUTCDATETIME()
                      AND r.libcal_room_id IS NOT NULL;

                    IF @@ROWCOUNT = 0
                    BEGIN
                        ROLLBACK TRANSACTION;
                        SELECT 'rejected' AS outcome;
                        RETURN;
                    END;

                    SELECT
                        'accepted' AS outcome,
                        b.id,
                        b.start_time,
                        b.end_time,
                        r.libcal_room_id,
                        r.name AS room_name
                    FROM dbo.bookings b
                    INNER JOIN dbo.rooms r
                        ON r.id = b.room_id
                    WHERE b.id = @id;

                    COMMIT TRANSACTION;
                `);

            const reservation = result.recordset[0];

            if (reservation.outcome !== "accepted") {
                return {
                    status: 409,
                    jsonBody: {
                        error: "Reservation is unavailable, expired, or already processed."
                    }
                };
            }

            claimed = true;

            const start = toEasternTime(reservation.start_time);
            const end = toEasternTime(reservation.end_time);

            const automation = await callAutomation("reserve", {
                room_id: reservation.libcal_room_id,
                date: start.date,
                start_time: start.time,
                end_time: end.time
            });

            const success =
                automation.success === true &&
                automation.status === "demo_ready" &&
                automation.availability_verified === true &&
                automation.time_selection_verified === true &&
                automation.reservation_submitted === false;

            const finalStatus = success ? "demo_ready" : "failed";

            const failureReason = success
                ? null
                : "Room availability or selection could not be verified.";

            const update = await pool.request()
                .input("id", sql.Int, reservationId)
                .input("userId", sql.Int, user.id)
                .input("status", sql.NVarChar(20), finalStatus)
                .input("reason", sql.NVarChar(500), failureReason)
                .query(`
                    UPDATE dbo.bookings
                    SET status = @status,
                        failure_reason = @reason,
                        hold_expires_at = NULL
                    WHERE id = @id
                      AND user_id = @userId
                      AND status = 'pending'
                      AND hold_expires_at > SYSUTCDATETIME();
                `);

            if (update.rowsAffected[0] !== 1) {
                return {
                    status: 409,
                    jsonBody: {
                        error: "Reservation processing window expired or was interrupted."
                    }
                };
            }

            claimed = false;

            return {
                status: success ? 200 : 409,
                jsonBody: {
                    success,
                    reservation_id: reservationId,
                    status: finalStatus,
                    room_name: reservation.room_name,
                    date: start.date,
                    start_time: start.time,
                    end_time: end.time,
                    reservation_submitted: false,
                    message: success
                        ? "Demo selection verified. No actual booking submitted."
                        : failureReason,
                    ...(success ? {} : { error: failureReason })
                }
            };

        } catch (error) {
            context.error("Reservation confirmation failed.");

            if (claimed && pool && reservationId && user) {
                try {
                    await pool.request()
                        .input("id", sql.Int, reservationId)
                        .input("userId", sql.Int, user.id)
                        .query(`
                            UPDATE dbo.bookings
                            SET status = 'failed',
                                failure_reason = 'Automation processing failed.',
                                hold_expires_at = NULL
                            WHERE id = @id
                              AND user_id = @userId
                              AND status = 'pending';
                        `);
                } catch {
                    context.error("Reservation cleanup failed.");
                }
            }

            return {
                status: 500,
                jsonBody: {
                    success: false,
                    error: "Unable to process reservation confirmation."
                }
            };
        }
    }
});
