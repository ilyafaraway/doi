//! doi fork: reads Excel and OpenDocument tables (`.xlsx`, `.xls`, `.ods`…)
//! so the explorer can show them read-only instead of "Binary files cannot be
//! edited".

use calamine::{open_workbook_auto, Data, Reader};
use serde::Serialize;

/// Rows and columns past these are cut so a huge sheet cannot freeze the UI.
const MAX_ROWS: usize = 5_000;
const MAX_COLS: usize = 200;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetPreview {
    name: String,
    rows: Vec<Vec<String>>,
    /// The sheet had more rows or columns than were sent.
    truncated: bool,
}

#[tauri::command(async)]
pub fn read_spreadsheet(path: String) -> Result<Vec<SheetPreview>, String> {
    let mut workbook = open_workbook_auto(&path).map_err(|e| e.to_string())?;
    let mut sheets = Vec::new();
    for name in workbook.sheet_names().to_owned() {
        let Ok(range) = workbook.worksheet_range(&name) else {
            sheets.push(SheetPreview {
                name,
                rows: Vec::new(),
                truncated: false,
            });
            continue;
        };
        let (height, width) = range.get_size();
        let rows = range
            .rows()
            .take(MAX_ROWS)
            .map(|row| row.iter().take(MAX_COLS).map(cell_text).collect())
            .collect();
        sheets.push(SheetPreview {
            name,
            rows,
            truncated: height > MAX_ROWS || width > MAX_COLS,
        });
    }
    Ok(sheets)
}

fn cell_text(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(value) => value.clone(),
        Data::Float(value) => format_number(*value),
        Data::Int(value) => value.to_string(),
        Data::Bool(value) => if *value { "TRUE" } else { "FALSE" }.into(),
        Data::DateTime(value) if value.is_datetime() => format_serial_date(value.as_f64()),
        Data::DateTime(value) => format_number(value.as_f64()),
        Data::DateTimeIso(value) | Data::DurationIso(value) => value.clone(),
        Data::Error(error) => format!("#{error:?}"),
    }
}

/// Whole numbers without ".0"; others rounded the way a sheet usually shows
/// them: two decimals, four for small fractions.
fn format_number(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        return format!("{}", value as i64);
    }
    let text = if value.abs() >= 1.0 {
        format!("{:.2}", value)
    } else {
        format!("{:.4}", value)
    };
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// An Excel date serial (days since 1899-12-30) as `YYYY-MM-DD[ HH:MM]`.
fn format_serial_date(serial: f64) -> String {
    let days = serial.floor() as i64;
    let minutes = ((serial - serial.floor()) * 1440.0).round() as i64;
    // Days from 1970-01-01, then Howard Hinnant's civil-from-days.
    let z = days - 25_569 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let date = format!("{year:04}-{month:02}-{day:02}");
    if minutes == 0 {
        date
    } else {
        format!("{date} {:02}:{:02}", minutes / 60 % 24, minutes % 60)
    }
}

#[cfg(test)]
mod tests {
    use super::{format_number, format_serial_date};

    #[test]
    fn numbers_read_like_a_spreadsheet() {
        assert_eq!(format_number(42.0), "42");
        assert_eq!(format_number(0.1 + 0.2), "0.3");
        assert_eq!(format_number(-1.25), "-1.25");
        assert_eq!(format_number(11.7547740166), "11.75");
        assert_eq!(format_number(0.123456), "0.1235");
    }

    #[test]
    fn dates_read_like_a_spreadsheet() {
        assert_eq!(format_serial_date(46_365.0), "2026-12-09");
        assert_eq!(format_serial_date(46_365.5), "2026-12-09 12:00");
        assert_eq!(format_serial_date(25_569.0), "1970-01-01");
    }
}
