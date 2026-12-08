const { test } = require("node:test");
const assert = require("node:assert/strict");

const USER_A = {
    id: 101,
    name: "Test User A",
    role: "student"
};

const USER_B = {
    id: 102,
    name: "Test User B",
    role: "student"
};

const RESERVATION_A = {
    reservation_id: 1001,
    user_id: USER_A.id,
    room_id: 1,
    status: "held"
};

const RESERVATION_B = {
    reservation_id: 1002,
    user_id: USER_B.id,
    room_id: 2,
    status: "held"
};

test("Ownership test fixtures use distinct identities", () => {
    assert.notEqual(USER_A.id, USER_B.id);

    assert.notEqual(
        RESERVATION_A.reservation_id,
        RESERVATION_B.reservation_id
    );

    assert.equal(
        RESERVATION_A.user_id,
        USER_A.id
    );

    assert.equal(
        RESERVATION_B.user_id,
        USER_B.id
    );
});

const {
    loadHandler
} = require("./helpers/loadHandler");

test("All reservation handlers load with mocked dependencies", () => {
    const names = [
        "myReservations",
        "confirmReservation",
        "cancelReservation",
        "holds"
    ];

    for (const name of names) {
        const result = loadHandler(name, {
            user: USER_A
        });

        assert.equal(
            typeof result.handler,
            "function"
        );

        assert.equal(result.queries.length, 0);
        assert.equal(result.automationCalls.length, 0);
    }
});

const context = {
    error() {},
    log() {},
    warn() {}
};

const reservations = [
    RESERVATION_A,
    RESERVATION_B
];

for (const user of [USER_A, USER_B]) {
    test(
        `User ${user.id} receives only their own reservations`,
        async () => {
            const mock = loadHandler("myReservations", {
                user,

                query({ statement, parameters }) {
                    assert.equal(
                        parameters.userId,
                        user.id
                    );

                    assert.match(
                        statement,
                        /WHERE b\.user_id\s*=\s*@userId/i
                    );

                    const updates = statement.match(
                        /UPDATE dbo\.bookings[\s\S]*?;/gi
                    ) || [];

                    assert.equal(updates.length, 2);

                    for (const update of updates) {
                        assert.match(
                            update,
                            /WHERE user_id\s*=\s*@userId/i
                        );
                    }

                    return {
                        recordset: reservations
                            .filter(
                                r => r.user_id === parameters.userId
                            )
                            .map(({ user_id, ...record }) => record)
                    };
                }
            });

            const response = await mock.handler(
                {},
                context
            );

            assert.equal(response.status, 200);

            assert.equal(
                response.headers["Cache-Control"],
                "no-store"
            );

            assert.equal(response.jsonBody.length, 1);

            const expected = user.id === USER_A.id
                ? RESERVATION_A
                : RESERVATION_B;

            assert.equal(
                response.jsonBody[0].reservation_id,
                expected.reservation_id
            );

            assert.equal(mock.queries.length, 1);
            assert.equal(mock.automationCalls.length, 0);
        }
    );
}

test("Unauthenticated history request executes no SQL", async () => {
    const mock = loadHandler("myReservations", {
        user: null
    });

    const response = await mock.handler(
        {},
        context
    );

    assert.equal(response.status, 401);

    assert.equal(
        response.jsonBody.error,
        "Authentication required."
    );

    assert.equal(mock.queries.length, 0);
    assert.equal(mock.automationCalls.length, 0);
});

test("User B cannot confirm User A's reservation", async () => {
    const mock = loadHandler("confirmReservation", {
        user: USER_B,

        query({ statement, parameters }) {
            assert.equal(
                parameters.id,
                RESERVATION_A.reservation_id
            );

            assert.equal(
                parameters.userId,
                USER_B.id
            );

            assert.match(
                statement,
                /user_id\s*=\s*@userId/i
            );

            return {
                recordset: [{ outcome: "rejected" }],
                rowsAffected: [0]
            };
        }
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_A.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 409);
    assert.equal(mock.queries.length, 1);
    assert.equal(mock.automationCalls.length, 0);
});

test("User A cannot confirm User B's reservation", async () => {
    const mock = loadHandler("confirmReservation", {
        user: USER_A,

        query({ statement, parameters }) {
            assert.equal(
                parameters.id,
                RESERVATION_B.reservation_id
            );

            assert.equal(
                parameters.userId,
                USER_A.id
            );

            assert.match(
                statement,
                /user_id\s*=\s*@userId/i
            );

            return {
                recordset: [{ outcome: "rejected" }],
                rowsAffected: [0]
            };
        }
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_B.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 409);
    assert.equal(mock.queries.length, 1);
    assert.equal(mock.automationCalls.length, 0);
});

test("Unauthenticated confirmation executes no SQL or automation", async () => {
    const mock = loadHandler("confirmReservation", {
        user: null
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_A.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 401);
    assert.equal(mock.queries.length, 0);
    assert.equal(mock.automationCalls.length, 0);
});

test("User B cannot cancel User A's reservation", async () => {
    const mock = loadHandler("cancelReservation", {
        user: USER_B,

        query({ statement, parameters }) {
            assert.equal(
                parameters.id,
                RESERVATION_A.reservation_id
            );

            assert.equal(parameters.userId, USER_B.id);

            assert.match(
                statement,
                /user_id\s*=\s*@userId/i
            );

            return {
                recordset: [],
                rowsAffected: [0]
            };
        }
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_A.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 409);
    assert.equal(
        response.jsonBody.error,
        "Reservation cannot be cancelled."
    );
    assert.equal(mock.queries.length, 1);
    assert.equal(mock.automationCalls.length, 0);
});

test("User A cannot cancel User B's reservation", async () => {
    const mock = loadHandler("cancelReservation", {
        user: USER_A,

        query({ statement, parameters }) {
            assert.equal(
                parameters.id,
                RESERVATION_B.reservation_id
            );

            assert.equal(parameters.userId, USER_A.id);

            assert.match(
                statement,
                /user_id\s*=\s*@userId/i
            );

            return {
                recordset: [],
                rowsAffected: [0]
            };
        }
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_B.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 409);
    assert.equal(
        response.jsonBody.error,
        "Reservation cannot be cancelled."
    );
    assert.equal(mock.queries.length, 1);
    assert.equal(mock.automationCalls.length, 0);
});

test("Unauthenticated cancellation executes no SQL", async () => {
    const mock = loadHandler("cancelReservation", {
        user: null
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_A.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 401);
    assert.equal(mock.queries.length, 0);
    assert.equal(mock.automationCalls.length, 0);
});

test("User A can cancel their own eligible reservation", async () => {
    const mock = loadHandler("cancelReservation", {
        user: USER_A,

        query({ statement, parameters }) {
            assert.equal(
                parameters.id,
                RESERVATION_A.reservation_id
            );

            assert.equal(parameters.userId, USER_A.id);

            assert.match(
                statement,
                /user_id\s*=\s*@userId/i
            );

            assert.match(
                statement,
                /SET\s+status\s*=\s*'cancelled'/i
            );

            return {
                recordset: [
                    {
                        reservation_id:
                            RESERVATION_A.reservation_id,
                        status: "cancelled"
                    }
                ],
                rowsAffected: [1]
            };
        }
    });

    const response = await mock.handler(
        {
            params: {
                id: String(RESERVATION_A.reservation_id)
            }
        },
        context
    );

    assert.equal(response.status, 200);
    assert.equal(response.jsonBody.success, true);
    assert.equal(response.jsonBody.status, "cancelled");

    assert.equal(
        response.jsonBody.reservation_id,
        RESERVATION_A.reservation_id
    );

    assert.equal(mock.queries.length, 1);
    assert.equal(mock.automationCalls.length, 0);
});

function validHoldBody(overrides = {}) {
    const tomorrow = new Date(Date.now() + 86400000);

    tomorrow.setUTCHours(18, 0, 0, 0);

    const end = new Date(
        tomorrow.getTime() + 3600000
    );

    return {
        room_id: 1,
        start: tomorrow.toISOString(),
        end: end.toISOString(),
        ...overrides
    };
}

test("Unauthenticated user cannot create a reservation", async () => {
    const mock = loadHandler("holds", {
        user: null
    });

    const response = await mock.handler(
        {
            json: async () => validHoldBody()
        },
        context
    );

    assert.equal(response.status, 401);
    assert.equal(mock.queries.length, 0);
    assert.equal(mock.automationCalls.length, 0);
});

for (const [owner, other] of [
    [USER_A, USER_B],
    [USER_B, USER_A]
]) {
    test(
        `User ${owner.id} cannot assign reservation ownership to user ${other.id}`,
        async () => {
            const body = validHoldBody({
                user_id: other.id,
                userId: other.id
            });

            const mock = loadHandler("holds", {
                user: owner,

                query({ statement, parameters }) {
                    assert.equal(
                        parameters.userId,
                        owner.id
                    );

                    assert.notEqual(
                        parameters.userId,
                        other.id
                    );

                    assert.equal(
                        parameters.roomId,
                        body.room_id
                    );

                    assert.equal(
                        parameters.start.toISOString(),
                        body.start
                    );

                    assert.equal(
                        parameters.end.toISOString(),
                        body.end
                    );

                    assert.match(
                        statement,
                        /INSERT\s+INTO\s+dbo\.bookings/i
                    );

                    assert.match(
                        statement,
                        /VALUES\s*\(\s*@roomId\s*,\s*@userId/i
                    );

                    return {
                        recordset: [{
                            outcome: "created",
                            reservation_id: 9001,
                            hold_expires_at: new Date(
                                Date.now() + 120000
                            )
                        }]
                    };
                }
            });

            const response = await mock.handler(
                {
                    json: async () => body
                },
                context
            );

            assert.equal(response.status, 201);
            assert.equal(response.jsonBody.success, true);
            assert.equal(response.jsonBody.status, "held");
            assert.equal(response.jsonBody.reservation_id, 9001);
            assert.equal(mock.queries.length, 1);
            assert.equal(mock.automationCalls.length, 0);
        }
    );
}

test("Invalid reservation input executes no SQL", async () => {
    const mock = loadHandler("holds", {
        user: USER_A
    });

    const response = await mock.handler(
        {
            json: async () => validHoldBody({
                room_id: 0
            })
        },
        context
    );

    assert.equal(response.status, 400);
    assert.equal(mock.queries.length, 0);
    assert.equal(mock.automationCalls.length, 0);
});

test("Conflicting reservation is rejected without automation", async () => {
    const mock = loadHandler("holds", {
        user: USER_A,

        query({ statement, parameters }) {
            assert.equal(parameters.userId, USER_A.id);

            assert.match(
                statement,
                /IF\s+EXISTS/i
            );

            return {
                recordset: [{
                    outcome: "conflict"
                }]
            };
        }
    });

    const response = await mock.handler(
        {
            json: async () => validHoldBody()
        },
        context
    );

    assert.equal(response.status, 409);
    assert.equal(mock.queries.length, 1);
    assert.equal(mock.automationCalls.length, 0);
});

test("Oversized room ID is rejected before SQL execution", async () => {
    const mock = loadHandler("holds", {
        user: USER_A
    });

    const response = await mock.handler(
        {
            json: async () => validHoldBody({
                room_id: 2147483648
            })
        },
        context
    );

    assert.equal(response.status, 400);
    assert.equal(mock.queries.length, 0);
    assert.equal(mock.automationCalls.length, 0);
});
