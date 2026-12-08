
from playwright.sync_api import sync_playwright
from date_navigation import navigate_to_date
from urllib.parse import parse_qs
import json
import re

URL = "https://umd.libcal.com/spaces?lid=2552&gid=23067&c=0"
GRID_URL = "https://umd.libcal.com/spaces/availability/grid"


def check_availability(date=None):

    with sync_playwright() as p:

        browser = p.chromium.launch(headless=True)

        try:

            page = browser.new_page()

            # 1. Capture initial calendar response
            with page.expect_response(
                lambda response: response.url == GRID_URL
                and response.status == 200,
                timeout=30000
            ) as response_info:

                page.goto(URL)

            response = response_info.value
            data = response.json()

            # 2. Identify initially loaded date
            params = parse_qs(
                response.request.post_data or ""
            )

            initial_date = params.get("start", [None])[0]

            # 3. Navigate to requested date
            if date is not None and date != initial_date:

                page.wait_for_selector(
                    ".fc-timeline-event",
                    timeout=30000
                )

                data = navigate_to_date(page, date)

                page.locator(
                    f'.fc-timeline-slot[data-date^="{date}"]'
                ).first.wait_for(
                    state="attached",
                    timeout=30000
                )

            slots = data["slots"]

            # 4. Extract room information
            page.wait_for_selector(
                ".fc-datagrid-cell[data-resource-id]",
                timeout=30000
            )

            room_elements = page.locator(
                ".fc-datagrid-cell[data-resource-id]"
            )

            room_mapping = {}

            for room in room_elements.all():

                resource_id = room.get_attribute(
                    "data-resource-id"
                )

                if not resource_id or not resource_id.startswith("eid_"):
                    continue

                room_id = int(
                    resource_id.replace("eid_", "")
                )

                room_text = room.inner_text().strip()

                match = re.match(
                    r"(.+?)\s*\(Capacity\s+(\d+)\)",
                    room_text
                )

                if match:
                    room_name = match.group(1).strip()
                    capacity = int(match.group(2))

                else:
                    room_name = room_text
                    capacity = None

                room_mapping[room_id] = {
                    "room_name": room_name,
                    "capacity": capacity
                }

            # 5. Filter available slots
            available_slots = []

            for slot in slots:

                if slot.get("className") is None:

                    room_id = slot["itemId"]

                    room_info = room_mapping.get(
                        room_id, {}
                    )

                    available_slots.append({
                        "room_id": room_id,
                        "room_name": room_info.get("room_name"),
                        "capacity": room_info.get("capacity"),
                        "date": slot["start"].split(" ")[0],
                        "start_time": slot["start"].split(" ")[1],
                        "end_time": slot["end"].split(" ")[1],
                        "start": slot["start"],
                        "end": slot["end"]
                    })

            # 6. Verify availability
            page.wait_for_selector(
                ".fc-timeline-event",
                timeout=30000
            )

            html_count = page.locator(
                ".s-lc-eq-avail"
            ).count()

            json_count = len(available_slots)

            unmapped_room_ids = sorted({
                slot["room_id"]
                for slot in available_slots
                if slot["room_name"] is None
            })

            retrieved_dates = sorted({
                slot["start"].split(" ")[0]
                for slot in slots
            })

            print("\n--- Availability Verification ---")
            print("Requested date:", date)
            print("Retrieved dates:", retrieved_dates)
            print("HTML available slots:", html_count)
            print("JSON available slots:", json_count)
            print("Counts match:", html_count == json_count)
            print("Total mapped rooms:", len(room_mapping))
            print("Unmapped room IDs:", unmapped_room_ids)
            print("Bookings count:", len(data.get("bookings", [])))

            # 7. Return structured results
            return {
                "success": True,
                "location": "McKeldin Library",
                "retrieved_dates": retrieved_dates,
                "total_rooms": len(room_mapping),
                "total_slots": len(slots),
                "total_available": len(available_slots),
                "unmapped_room_ids": unmapped_room_ids,
                "available_slots": available_slots
            }

        finally:

            browser.close()


if __name__ == "__main__":

    result = check_availability(date="2026-12-08")

    print("Total rooms:", result["total_rooms"])
    print("Total slots:", result["total_slots"])
    print("Total available:", result["total_available"])
    print("Unmapped room IDs:", result["unmapped_room_ids"])
