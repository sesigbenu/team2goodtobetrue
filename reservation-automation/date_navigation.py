
from datetime import datetime, timezone
from urllib.parse import parse_qs

GRID_URL = "https://umd.libcal.com/spaces/availability/grid"


def navigate_to_date(page, date):

    # Convert requested date to Unix milliseconds
    target_date = datetime.strptime(
        date, "%Y-%m-%d"
    ).replace(tzinfo=timezone.utc)

    timestamp = int(target_date.timestamp() * 1000)

    # Open date picker
    page.locator(".fc-goToDate-button").click()

    # Locate the exact date
    date_cell = page.locator(
        f'td.day[data-date="{timestamp}"]'
    )

    date_cell.wait_for(
        state="visible",
        timeout=10000
    )

    # Verify the response belongs to the requested date
    def matches_date(response):

        if response.url != GRID_URL:
            return False

        if response.status != 200:
            return False

        params = parse_qs(
            response.request.post_data or ""
        )

        return params.get("start") == [date]

    # Select date and capture availability response
    with page.expect_response(
        matches_date,
        timeout=30000
    ) as response_info:

        date_cell.click()

    return response_info.value.json()
