
import azure.functions as func
import logging
import json

from search import search_rooms
from reservation import prepare_reservation


app = func.FunctionApp(
    http_auth_level=func.AuthLevel.FUNCTION
)


# Standard JSON response
def json_response(data, status_code=200):

    return func.HttpResponse(
        body=json.dumps(data),
        status_code=status_code,
        mimetype="application/json"
    )


# 1. Health check endpoint
@app.route(
    route="health",
    methods=["GET"]
)
def health(req: func.HttpRequest):

    return json_response({
        "success": True,
        "status": "running",
        "service": "UMD Study Space Reservation"
    })


# 2. Room search endpoint
@app.route(
    route="search",
    methods=["POST"]
)
def search(req: func.HttpRequest):

    logging.info("Room search request received.")

    try:

        body = req.get_json()

        date = body["date"]
        start_time = body["start_time"]
        end_time = body["end_time"]
        capacity = int(body["capacity"])

        result = search_rooms(
            date=date,
            start_time=start_time,
            end_time=end_time,
            capacity=capacity
        )

        return json_response(result)

    except (KeyError, ValueError, TypeError):

        return json_response({
            "success": False,
            "message": "Invalid or missing search parameters."
        }, 400)

    except Exception as e:

        logging.error(
            "Search failed: %s",
            type(e).__name__
        )

        return json_response({
            "success": False,
            "message": "Room search failed."
        }, 500)


# 3. Reservation preparation endpoint
@app.route(
    route="reserve",
    methods=["POST"]
)
def reserve(req: func.HttpRequest):

    logging.info("Reservation request received.")

    try:

        body = req.get_json()

        room_id = int(body["room_id"])
        date = body["date"]
        start_time = body["start_time"]
        end_time = body["end_time"]

        result = prepare_reservation(
            room_id=room_id,
            date=date,
            start_time=start_time,
            end_time=end_time,
            mode="demo"
        )

        return json_response(result)

    except (KeyError, ValueError, TypeError):

        return json_response({
            "success": False,
            "message": "Invalid or missing reservation parameters."
        }, 400)

    except Exception as e:

        logging.error(
            "Reservation failed: %s",
            type(e).__name__
        )

        return json_response({
            "success": False,
            "message": "Reservation preparation failed."
        }, 500)
