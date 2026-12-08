const { app } = require("@azure/functions");
const { sql, getPool } = require("../sql");
const { getCurrentUser } = require("../auth");

app.http("holds", {
    methods: ["POST"],
    route: "holds",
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

            let body;

            try {
                body = await request.json();
            } catch {
                return {
                    status: 400,
                    jsonBody: { error: "Invalid JSON body." }
                };
            }

            const roomId = Number(body?.room_id);
            const start = new Date(body?.start);
            const end = new Date(body?.end);
            const duration = (end - start) / 60000;

            if (
                !Number.isInteger(roomId) ||
                roomId <= 0 ||
                roomId > 2147483647 ||
                typeof body?.start !== "string" ||
                typeof body?.end !== "string" ||
                !/(Z|[+-]\d{2}:\d{2})$/.test(body.start) ||
                !/(Z|[+-]\d{2}:\d{2})$/.test(body.end) ||
                Number.isNaN(start.getTime()) ||
                Number.isNaN(end.getTime()) ||
                start <= new Date() ||
                duration <= 0 ||
                duration > 240 ||
                start.getTime() % 1800000 !== 0 ||
                end.getTime() % 1800000 !== 0
            ) {
                return {
                    status: 400,
                    jsonBody: {
                        error: "Invalid room or reservation window."
                    }
                };
            }

            const formatter = new Intl.DateTimeFormat("en-US", {
                timeZone: "America/New_York",
                year: "numeric",
                month: "2-digit",
                day: "2-digit"
            });

            if (formatter.format(start) !== formatter.format(end)) {
                return {
                    status: 400,
                    jsonBody: {
                        error: "Reservation must be within one day."
                    }
                };
            }

            const pool = await getPool();

            const result = await pool.request()
                .input("roomId", sql.Int, roomId)
                .input("userId", sql.Int, user.id)
                .input("start", sql.DateTime2, start)
                .input("end", sql.DateTime2, end)
                .query(`
                    SET NOCOUNT ON;
                    SET XACT_ABORT ON;

                    BEGIN TRANSACTION;

                    DECLARE @lockedRoom INT;
                    DECLARE @now DATETIME2;
                    DECLARE @expires DATETIME2;

                    SELECT @lockedRoom = id
                    FROM dbo.rooms WITH (UPDLOCK, HOLDLOCK)
                    WHERE id = @roomId
                      AND libcal_room_id IS NOT NULL;

                    IF @lockedRoom IS NULL
                    BEGIN
                        ROLLBACK TRANSACTION;
                        SELECT 'not_found' AS outcome;
                        RETURN;
                    END;

                    SET @now = SYSUTCDATETIME();

                    IF @start <= @now
                    BEGIN
                        ROLLBACK TRANSACTION;
                        SELECT 'invalid_time' AS outcome;
                        RETURN;
                    END;

                    UPDATE dbo.bookings
                    SET status = 'expired'
                    WHERE room_id = @roomId
                      AND status = 'held'
                      AND hold_expires_at <= @now;

                    IF EXISTS (
                        SELECT 1
                        FROM dbo.bookings
                        WHERE room_id = @roomId
                          AND start_time < @end
                          AND end_time > @start
                          AND (
                              (status = 'confirmed' OR (status = 'pending' AND hold_expires_at > @now))
                              OR (
                                  status = 'held'
                                  AND hold_expires_at > @now
                              )
                          )
                    )
                    BEGIN
                        ROLLBACK TRANSACTION;
                        SELECT 'conflict' AS outcome;
                        RETURN;
                    END;

                    SET @expires = DATEADD(SECOND, 120, @now);

                    INSERT INTO dbo.bookings (
                        room_id,
                        user_id,
                        start_time,
                        end_time,
                        status,
                        hold_expires_at
                    )
                    VALUES (
                        @roomId,
                        @userId,
                        @start,
                        @end,
                        'held',
                        @expires
                    );

                    DECLARE @bookingId INT =
                        CONVERT(INT, SCOPE_IDENTITY());

                    COMMIT TRANSACTION;

                    SELECT
                        'created' AS outcome,
                        @bookingId AS reservation_id,
                        @expires AS hold_expires_at;
                `);

            const hold = result.recordset[0];

            if (hold.outcome === "not_found") {
                return {
                    status: 404,
                    jsonBody: { error: "Room not found." }
                };
            }

            if (hold.outcome === "invalid_time") {
                return {
                    status: 400,
                    jsonBody: { error: "Start time has passed." }
                };
            }

            if (hold.outcome === "conflict") {
                return {
                    status: 409,
                    jsonBody: {
                        error: "Room is already held or reserved."
                    }
                };
            }

            return {
                status: 201,
                jsonBody: {
                    success: true,
                    reservation_id: hold.reservation_id,
                    status: "held",
                    hold_seconds: Math.max(
                        0,
                        Math.ceil(
                            (new Date(hold.hold_expires_at) -
                                Date.now()) / 1000
                        )
                    ),
                    hold_expires_at: hold.hold_expires_at
                }
            };

        } catch (error) {
            context.error("Unable to create reservation hold.");

            return {
                status: 500,
                jsonBody: {
                    error: "Unable to create reservation hold."
                }
            };
        }
    }
});
