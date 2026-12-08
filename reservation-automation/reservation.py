
from playwright.sync_api import sync_playwright
from date_navigation import navigate_to_date
from datetime import datetime, timedelta
from urllib.parse import parse_qs
import json

URL = "https://umd.libcal.com/spaces?lid=2552&gid=23067&c=0"
GRID_URL = "https://umd.libcal.com/spaces/availability/grid"


# Return a standardized failure response
def failure(message):

    return {
        "success": False,
        "status": "failed",
        "message": message,
        "reservation_submitted": False
    }


# Find the exact available time slot
def find_available_slot(page, room_id, date, start_time):

    room = page.locator(
        f'.fc-timeline-lane[data-resource-id="eid_{room_id}"]'
    )

    room.wait_for(state="attached", timeout=30000)

    target_time = page.locator(
        f'td.fc-timeline-slot[data-date="{date}T{start_time}:00"]'
    )

    target_time.wait_for(
        state="attached",
        timeout=30000
    )

    target_x = target_time.evaluate("""
        (el) => {
            const rect = el.getBoundingClientRect();
            return rect.x + rect.width / 2;
        }
    """)

    matches = []

    for slot in room.locator(".s-lc-eq-avail").all():

        bounds = slot.evaluate("""
            (el) => {
                const rect = el.getBoundingClientRect();

                return {
                    left: rect.left,
                    right: rect.right
                };
            }
        """)

        if bounds["left"] <= target_x < bounds["right"]:
            matches.append(slot)

    if len(matches) != 1:
        return None

    return matches[0]


# Main reservation function
def prepare_reservation(
    room_id,
    date,
    start_time,
    end_time,
    mode="demo"
):

    if mode not in ["demo", "local"]:
        return failure("Invalid execution mode.")

    # 1. Validate input
    try:

        room_id = int(room_id)

        requested_start = datetime.strptime(
            f"{date} {start_time}",
            "%Y-%m-%d %H:%M"
        )

        requested_end = datetime.strptime(
            f"{date} {end_time}",
            "%Y-%m-%d %H:%M"
        )

    except (ValueError, TypeError):

        return failure("Invalid room ID, date or time format.")

    if requested_end <= requested_start:

        return failure(
            "End time must be after start time."
        )

    if (
        requested_start.minute not in [0, 30]
        or requested_end.minute not in [0, 30]
    ):

        return failure(
            "Reservations must use 30-minute intervals."
        )

    duration_minutes = int(
        (requested_end - requested_start)
        .total_seconds() / 60
    )

    if duration_minutes > 240:

        return failure(
            "Reservation cannot exceed four hours."
        )

    # 2. Start Playwright
    with sync_playwright() as p:

        browser = None

        try:

            browser = p.chromium.launch(
                headless=(mode == "demo")
            )

            page = browser.new_page(
                timezone_id="America/New_York"
            )

            # 3. Load LibCal
            with page.expect_response(
                lambda r: r.url == GRID_URL
                and r.status == 200,
                timeout=30000
            ) as response_info:

                page.goto(URL)

            response = response_info.value
            data = response.json()

            params = parse_qs(
                response.request.post_data or ""
            )

            initial_date = params.get(
                "start", [None]
            )[0]

            page.wait_for_selector(
                ".fc-timeline-event",
                timeout=30000
            )

            # 4. Navigate to requested date
            if date != initial_date:

                data = navigate_to_date(page, date)

            page.locator(
                f'.fc-timeline-slot[data-date^="{date}"]'
            ).first.wait_for(
                state="attached",
                timeout=30000
            )

            # 5. Verify the entire reservation period
            available_times = {
                datetime.fromisoformat(slot["start"])
                for slot in data.get("slots", [])
                if slot["itemId"] == room_id
                and slot.get("className") is None
            }

            current_time = requested_start

            while current_time < requested_end:

                if current_time not in available_times:

                    return failure(
                        "Requested room is unavailable at "
                        + current_time.strftime("%H:%M")
                    )

                current_time += timedelta(minutes=30)

            print("Full reservation period is available.")

            # 6. Retrieve room name
            room_label = page.locator(
                f'.fc-datagrid-cell[data-resource-id="eid_{room_id}"]'
            )

            room_label.wait_for(
                state="attached",
                timeout=10000
            )

            room_name = room_label.inner_text().split(
                "(Capacity"
            )[0].strip()

            # 7. Find requested starting slot
            slot = find_available_slot(
                page,
                room_id,
                date,
                start_time
            )

            if slot is None:

                return failure(
                    "Could not uniquely identify requested slot."
                )

            slot.scroll_into_view_if_needed()
            slot.click()

            print("Start time selected.")

            # 8. Select requested end time
            dropdown = page.locator(
                "select.b-end-date"
            )

            dropdown.wait_for(
                state="visible",
                timeout=10000
            )

            target_value = requested_end.strftime(
                "%Y-%m-%d %H:%M:%S"
            )

            available_options = [
                option.get_attribute("value")
                for option in dropdown.locator("option").all()
                if not option.is_disabled()
            ]

            if target_value not in available_options:

                return failure(
                    "Requested end time is not offered."
                )

            dropdown.select_option(
                value=target_value
            )

            if dropdown.input_value() != target_value:

                return failure(
                    "End time selection failed."
                )

            print("End time selected.")

            # 9. Verify checkout button
            submit_times = page.get_by_role(
                "button",
                name="Submit Times",
                exact=True
            )

            submit_times.wait_for(
                state="visible",
                timeout=10000
            )

            if not submit_times.is_enabled():

                return failure(
                    "Checkout button is disabled."
                )

            # 10. Headless demo mode
            if mode == "demo":

                return {
                    "success": True,
                    "status": "demo_ready",
                    "mode": "demo",
                    "location": "McKeldin Library",
                    "room_id": room_id,
                    "room_name": room_name,
                    "date": date,
                    "start_time": start_time,
                    "end_time": end_time,
                    "duration_minutes": duration_minutes,
                    "availability_verified": True,
                    "time_selection_verified": True,
                    "authenticated": False,
                    "reservation_submitted": False,
                    "message": (
                        "Reservation selection prepared successfully. "
                        "No actual booking was submitted."
                    )
                }

            # 11. Local authenticated checkout mode
            submit_times.click()

            print("Complete UMD login and Duo if prompted.")
            print("Review the terms and click Continue.")
            print("Do not submit an actual booking.")

            # Wait for the user to complete authentication
            # and manually accept the terms.
            uid_input = page.get_by_role(
                "textbox",
                name="UID Number *",
                exact=True
            )

            uid_input.wait_for(
                state="visible",
                timeout=180000
            )

            # 12. Verify final booking form
            final_submit = page.get_by_role(
                "button",
                name="Submit my Booking",
                exact=True
            )

            final_submit.wait_for(
                state="visible",
                timeout=10000
            )

            print("Authenticated checkout form verified.")

            # 13. Release temporary booking hold
            remove_button = page.get_by_role(
                "button",
                name="Remove",
                exact=True
            )

            remove_button.click()

            remove_button.wait_for(
                state="hidden",
                timeout=10000
            )

            # The disappearance of the Remove button
            # verifies the UI changed, not the server state.

            return {
                "success": True,
                "status": "demo_ready",
                "mode": "local",
                "location": "McKeldin Library",
                "room_id": room_id,
                "room_name": room_name,
                "date": date,
                "start_time": start_time,
                "end_time": end_time,
                "duration_minutes": duration_minutes,
                "authenticated": True,
                "checkout_form_verified": True,
                "hold_removal_requested": True,
                "reservation_submitted": False,
                "message": (
                    "Authenticated checkout verified. "
                    "No actual booking was submitted."
                )
            }

        except Exception as e:

            # Do not return raw exception details that
            # could contain authentication-related URLs.
            return failure(
                "Reservation preparation failed: "
                + type(e).__name__
            )

        finally:

            if browser is not None:
                browser.close()


# 14. Test the reservation function
if __name__ == "__main__":

    result = prepare_reservation(
        room_id=86414,
        date="2026-12-08",
        start_time="14:00",
        end_time="16:00",
        mode="local"
    )

    print("\n--- Reservation Result ---")
    print(json.dumps(result, indent=4))
