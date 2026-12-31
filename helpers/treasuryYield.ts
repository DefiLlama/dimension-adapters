import { httpGet } from "../utils/fetchURL";

// US Treasury daily par yield curve, in percent
const TREASURY_YIELD_CURVE_URL = (year: number) => `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
const headers = {
    "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/90.0.4430.212 Safari/537.36"
};

//Rows are newest first, dated MM/DD/YYYY, and the Treasury only publishes on business days, so the
//rate of a day is the first row dated on or before it. The previous year is the fallback for the
//first days of January, before that year's first business day.
export async function get1MonthTBillYield(dateString: string): Promise<number> {
    const year = Number(dateString.slice(0, 4));
    for (const y of [year, year - 1]) {
        const csv = await httpGet(TREASURY_YIELD_CURVE_URL(y), { headers, responseType: "text" });
        const rows = String(csv).split("\n").filter(row => row.trim());
        if (rows.length < 2) continue;
        const column = rows[0].split(",").map(name => name.trim().replace(/"/g, "")).indexOf("1 Mo");
        if (column < 0) continue;
        const row = rows.slice(1).map(row => row.split(",")).find(([date]) => {
            const [month, day, rowYear] = date.split("/");
            return `${rowYear}-${month}-${day}` <= dateString;
        });
        if (!row) continue;
        const yieldPercent = Number(row[column]);
        if (!row[column] || !Number.isFinite(yieldPercent)) break;
        return yieldPercent;
    }
    throw new Error("Could not read the 1 month yield from the treasury daily yield curve");
}
