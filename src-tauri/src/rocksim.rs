//! RockSim Pro's GPS replay importer expects the Featherweight tracker header.
use std::collections::BTreeMap;
use std::fmt::Write;

use chrono::{DateTime, TimeDelta};
use serde_json::Value;

use crate::error::HostError;

const HEADER: &str = "UTCTIME,UNIXTIME,ALT,LAT,LON,#SATS,FIX,HORZV,VERTV,HEAD,FLAGS,>40,>32,>24,RSSI,BATT,Altitude AGL,Launch detection,Apogee detection,Landing detection,Distance (feet)\r\n";

const FEET_PER_METRE: f64 = 1.0 / 0.3048;

#[derive(Clone, Copy)]
struct Fix {
    ms: i64,
    lat: f64,
    lon: f64,
    satellites: u64,
}

// The log parser aligns all channels in seconds. The replay clock uses milliseconds.
fn records<'a>(log: &'a Value, channel: &str) -> impl Iterator<Item = (i64, &'a Value)> {
    log[channel]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let ms = (row["ts"].as_f64()? * 1000.0).round() as i64;
            Some((ms, row))
        })
}

fn wrap_longitude(lon: f64) -> f64 {
    if lon.abs() > 180.0 {
        (lon + 180.0).rem_euclid(360.0) - 180.0
    } else {
        lon
    }
}

// Local east and north displacement in metres, matching the GPS replay converter.
fn displacement(a: Fix, b: Fix) -> (f64, f64) {
    let east = wrap_longitude(b.lon - a.lon) * a.lat.to_radians().cos();
    (east * 111_195.0, (b.lat - a.lat) * 111_195.0)
}

fn distance(a: Fix, b: Fix) -> f64 {
    let (east, north) = displacement(a, b);
    east.hypot(north)
}

fn fixes(log: &Value) -> Vec<Fix> {
    let mut fixes: Vec<_> = records(log, "gnssInfo")
        .filter_map(|(ms, row)| {
            let fix = Fix {
                ms,
                lat: row["latitude"].as_f64()?,
                lon: row["longitude"].as_f64()?,
                satellites: row["satellites"].as_u64()?,
            };
            (fix.satellites >= 4 && fix.lat.abs() <= 90.0 && fix.lon.abs() <= 180.0).then_some(fix)
        })
        .collect();
    fixes.sort_by_key(|f| f.ms);
    fixes.dedup_by_key(|f| f.ms);

    // Ignore a lone kilometre-scale jump only when its neighbours agree.
    (0..fixes.len())
        .filter(|&i| {
            if i == 0 || i + 1 == fixes.len() {
                return true;
            }
            let (a, b, c) = (fixes[i - 1], fixes[i], fixes[i + 1]);
            distance(a, b).min(distance(b, c)) <= 1_000.0_f64.max(10.0 * distance(a, c))
        })
        .map(|i| fixes[i])
        .collect()
}

// HEAD is course over ground from successive fixes. No attitude data is used.
fn position(track: &[Fix], ms: i64) -> (Fix, f64, f64) {
    let i = track
        .partition_point(|fix| fix.ms <= ms)
        .clamp(1, track.len() - 1);
    let (a, b) = (track[i - 1], track[i]);
    if ms < a.ms || ms > b.ms {
        return (if ms < a.ms { a } else { b }, 0.0, 0.0);
    }
    let interval = (b.ms - a.ms) as f64;
    let t = (ms - a.ms) as f64 / interval;
    let fix = Fix {
        ms,
        lat: a.lat + (b.lat - a.lat) * t,
        lon: wrap_longitude(a.lon + wrap_longitude(b.lon - a.lon) * t),
        satellites: if ms == b.ms {
            b.satellites
        } else {
            a.satellites
        },
    };
    let (east, north) = displacement(a, b);
    let speed = east.hypot(north) * 1000.0 / interval;
    let course = if speed > 0.0 {
        east.atan2(north).to_degrees().rem_euclid(360.0)
    } else {
        0.0
    };
    (fix, speed, course)
}

#[derive(Clone, Copy)]
struct Sample {
    ms: i64,
    height: f64,
    velocity: f64,
}

fn samples(log: &Value, section: &str, key: &str) -> Vec<Sample> {
    let mut rows: Vec<_> = records(log, section)
        .filter_map(|(ms, row)| Some((ms, row[key].as_f64()?, row["velocity"].as_f64())))
        .collect();
    rows.sort_by_key(|row| row.0);
    rows.dedup_by_key(|row| row.0);
    rows.iter()
        .enumerate()
        .map(|(i, &(ms, height, velocity))| Sample {
            ms,
            height,
            // Filtered altitude logs may lack a recorded vertical speed.
            velocity: velocity.unwrap_or_else(|| {
                let a = rows[i.saturating_sub(1)];
                let b = rows[(i + 1).min(rows.len() - 1)];
                (b.1 - a.1) * 1000.0 / (b.0 - a.0).max(1) as f64
            }),
        })
        .collect()
}

// Match the compact replay's evenly spaced original samples between mandatory
// points. Interpolate only when a fix or state falls between height samples.
fn playback_rows(samples: &[Sample], mut marks: Vec<i64>) -> Vec<Sample> {
    let start = samples[0];
    let end = samples[samples.len() - 1];
    marks.retain(|&ms| ms > start.ms && ms < end.ms);
    marks.push(end.ms);
    marks.sort_unstable();
    marks.dedup();

    let mut rows = vec![start];
    let mut left = start.ms;
    for right in marks {
        let first = samples.partition_point(|p| p.ms <= left);
        let last = samples.partition_point(|p| p.ms < right);
        let spans = last - first + 1;
        let steps = spans.min(((right - left + 199) / 200) as usize);
        for step in 1..steps {
            let offset = (step as f64 * spans as f64 / steps as f64).round_ties_even();
            rows.push(samples[first + offset as usize - 1]);
        }
        let b = samples[last];
        if b.ms == right {
            rows.push(b);
        } else {
            let a = samples[last - 1];
            let t = (right - a.ms) as f64 / (b.ms - a.ms) as f64;
            rows.push(Sample {
                ms: right,
                height: a.height + t * (b.height - a.height),
                velocity: a.velocity + t * (b.velocity - a.velocity),
            });
        }
        left = right;
    }
    rows
}

fn flight_states(log: &Value) -> BTreeMap<u64, i64> {
    let mut states = BTreeMap::new();
    for (ms, row) in records(log, "flightStates") {
        if let Some(state) = row["state"].as_u64() {
            states.entry(state).or_insert(ms);
        }
    }
    // Prefer recorded state transitions. Use the corresponding Vega event
    // only if the transition is missing from this log.
    for (ms, row) in records(log, "eventInfo") {
        if let Some(event @ (2 | 4 | 6)) = row["event"].as_u64() {
            states.entry(event + 1).or_insert(ms);
        }
    }
    states
}

/// Estimate pressure altitude from the last second on the pad. The median
/// rejects spikes. Round to metres because local sea-level pressure is unknown.
fn estimated_pad_elevation_m(log: &Value, liftoff: i64) -> Option<f64> {
    let mut pressure: Vec<_> = records(log, "baro")
        .filter(|(ms, _)| (liftoff - 1000..liftoff).contains(ms))
        .filter_map(|(_, row)| row["P"].as_f64())
        .filter(|pa| (20_000.0..=110_000.0).contains(pa))
        .collect();
    if pressure.len() < 3 {
        return None;
    }
    pressure.sort_unstable_by(f64::total_cmp);
    let n = pressure.len();
    let median_pa = (pressure[(n - 1) / 2] + pressure[n / 2]) / 2.0;
    // NWS pressure altitude equation, with the station pressure in pascals.
    // https://www.weather.gov/media/epz/wxcalc/pressureAltitude.pdf
    let feet = 145_366.45 * (1.0 - (median_pa / 101_325.0).powf(0.190284));
    Some((feet * 0.3048).round())
}

pub fn replay_csv(log: &Value) -> Result<String, HostError> {
    let track = fixes(log);
    if track.len() < 2 {
        return Err(HostError::new(
            "missing_gnss",
            "RockSim Pro needs at least two valid GNSS fixes with four or more satellites.",
        ));
    }
    let mut flight = samples(log, "flightInfo", "height");
    if flight.len() < 2 {
        flight = samples(log, "filteredDataInfo", "filteredAltitudeAGL");
    }
    if flight.len() < 2 {
        return Err(HostError::new(
            "missing_altitude",
            "RockSim Pro needs at least two altitude samples above the launch site.",
        ));
    }
    let start = flight[0].ms;
    let end = flight.last().unwrap().ms;
    if track[0].ms >= end || track.last().unwrap().ms <= start {
        return Err(HostError::new(
            "missing_overlap",
            "The GNSS and altitude recordings do not overlap.",
        ));
    }

    let states = flight_states(log);
    let liftoff = states.get(&3).copied();
    let peak = flight
        .iter()
        .rev()
        .max_by(|a, b| a.height.total_cmp(&b.height))
        .unwrap();
    let fastest = flight
        .iter()
        .rev()
        .max_by(|a, b| a.velocity.total_cmp(&b.velocity))
        .unwrap();
    let apogee = states.get(&5).copied().unwrap_or(peak.ms);
    let touchdown = states.get(&7).copied();
    let mut marks = vec![peak.ms, fastest.ms];
    marks.extend(states.values().copied());
    marks.extend(track.iter().map(|p| p.ms));

    let mut voltage: Vec<_> = records(log, "voltageInfo")
        .filter_map(|(ms, row)| Some((ms, row["voltage"].as_f64()?)))
        .collect();
    voltage.sort_by_key(|r| r.0);

    // CFL times are relative. Start the first sample at 2000-01-01 00:00:00 UTC.
    let base = DateTime::from_timestamp(946_684_800, 0).unwrap();
    let pad = liftoff
        .and_then(|ms| estimated_pad_elevation_m(log, ms))
        .unwrap_or(0.0);

    let mut csv = String::from(HEADER);
    for sample in playback_rows(&flight, marks) {
        let ms = sample.ms;
        let stamp = base + TimeDelta::milliseconds(ms - start);
        let (fix, horizontal, course) = position(&track, ms);
        let launched = u8::from(liftoff.is_some_and(|t| ms >= t));
        let peaked = u8::from(ms >= apogee);
        let landed = u8::from(touchdown.is_some_and(|t| ms >= t));
        let count = voltage.partition_point(|row| row.0 <= ms);
        let battery = voltage[..count]
            .last()
            .map(|(_, v)| format!("{v:?}"))
            .unwrap_or_default();

        // Use fix code 3 for accepted positions and leave the five radio fields empty.
        write!(
            csv,
            "{},{:.3},{:.5},{:.9},{:.9},{},3,{:.3},{:.4},{course:.2},,,,,,\
             {battery},{:.5},{launched},{peaked},{landed},{:.3}\r\n",
            stamp.format("%b %d %Y %H:%M:%S%.3f UTC"),
            stamp.timestamp_millis() as f64 / 1000.0,
            (pad + sample.height) * FEET_PER_METRE,
            fix.lat,
            fix.lon,
            fix.satellites,
            horizontal * FEET_PER_METRE,
            sample.velocity * FEET_PER_METRE,
            sample.height * FEET_PER_METRE,
            distance(track[0], fix) * FEET_PER_METRE,
        )
        .unwrap();
    }
    Ok(csv)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn track() -> Value {
        json!([
            {"ts": -0.1, "latitude": 46.0, "longitude": 7.0, "satellites": 7},
            {"ts": 0.1, "latitude": 46.002, "longitude": 7.004, "satellites": 8}
        ])
    }

    #[test]
    fn matches_compact_tracker_rows_without_orientation() {
        let mut log = json!({
            "gnssInfo": track(),
            "flightInfo": [
                {"ts": -0.1, "height": 0.0, "velocity": 0.0},
                {"ts": 0.0, "height": 30.48, "velocity": 3.048},
                {"ts": 0.1, "height": 15.24, "velocity": -3.048}
            ],
            "flightStates": [
                {"ts": 0.0, "state": 3},
                {"ts": 0.1, "state": 5},
                {"ts": 0.1, "state": 7}
            ],
            "voltageInfo": [{"ts": -0.01, "voltage": 11.751}]
        });
        let csv = replay_csv(&log).unwrap();
        let lines: Vec<_> = csv.split_terminator("\r\n").collect();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0].split(',').nth(16), Some("Altitude AGL"));
        assert!(lines.iter().all(|line| line.split(',').count() == 21));
        // Expected values from the original GPS replay converter.
        assert_eq!(
            lines[1],
            "Jan 01 2000 00:00:00.000 UTC,946684800.000,0.00000,46.000000000,7.000000000,7,3,6244.807,0.0000,54.25,,,,,,,0.00000,0,0,0,0.000"
        );
        assert_eq!(
            lines[2],
            "Jan 01 2000 00:00:00.100 UTC,946684800.100,100.00000,46.001000000,7.002000000,7,3,6244.807,10.0000,54.25,,,,,,11.751,100.00000,1,0,0,624.481"
        );
        assert!(
            lines[3].ends_with(",8,3,6244.807,-10.0000,54.25,,,,,,11.751,50.00000,1,1,1,1248.961")
        );
        log["orientationInfo"] = json!([{"ts": 0.0, "q1_estimated": 0.7}]);
        assert_eq!(replay_csv(&log).unwrap(), csv);
    }

    #[test]
    fn uses_preflight_pressure_only_for_sea_level_altitude() {
        let mut log = json!({
            "gnssInfo": track(),
            "flightInfo": [{"ts": -0.1, "height": 0.0}, {"ts": 0.1, "height": 3.048}],
            "eventInfo": [{"event": 2, "ts": 0.0}],
            "baro": [
                {"ts": -2.0, "P": 90000}, {"ts": -0.9, "P": 0},
                {"ts": -0.5, "P": 94061}, {"ts": -0.4, "P": 94062},
                {"ts": -0.3, "P": 94078}, {"ts": -0.2, "P": 93907},
                {"ts": 0.0, "P": 80000}, {"ts": 0.1, "P": 70000}
            ]
        });
        assert_eq!(estimated_pad_elevation_m(&log, 0), Some(623.0));
        let csv = replay_csv(&log).unwrap();
        log["baro"] = json!([{"ts": -0.5, "P": 94061}]);
        let fallback = replay_csv(&log).unwrap();
        let first = csv.lines().nth(1).unwrap();
        assert!(first.starts_with("Jan 01 2000 00:00:00.000 UTC,946684800.000,2043.96325,"));
        for (auto, zero) in csv.lines().zip(fallback.lines()).skip(1) {
            assert!(auto.split(',').skip(3).eq(zero.split(',').skip(3)));
            assert_eq!(zero.split(',').nth(2), zero.split(',').nth(16));
        }
    }

    #[test]
    fn compacts_original_samples_and_keeps_off_grid_events() {
        let flight: Vec<_> = (0..=65)
            .map(|i| Sample {
                ms: i * 10,
                height: i as f64,
                velocity: 100.0,
            })
            .collect();
        let rows = playback_rows(&flight, vec![330, 330, 405]);
        let times: Vec<_> = rows.iter().map(|p| p.ms).collect();
        assert_eq!(times, [0, 160, 330, 405, 520, 650]);
        assert_eq!(rows[3].height, 40.5);
    }

    #[test]
    fn requires_two_valid_fixes_and_overlapping_altitudes() {
        let mut log = json!({"gnssInfo": track()});
        assert_eq!(replay_csv(&log).unwrap_err().code, "missing_altitude");
        log["filteredDataInfo"] = json!([
            {"ts": 1.0, "filteredAltitudeAGL": 0.0},
            {"ts": 2.0, "filteredAltitudeAGL": 3.048}
        ]);
        assert_eq!(replay_csv(&log).unwrap_err().code, "missing_overlap");
        log["filteredDataInfo"][0]["ts"] = json!(0.0);
        let csv = replay_csv(&log).unwrap();
        let last: Vec<_> = csv.lines().last().unwrap().split(',').collect();
        assert_eq!(&last[7..10], ["0.000", "5.0000", "0.00"]);
        assert_eq!(&last[15..20], ["", "10.00000", "0", "1", "0"]);
        log["gnssInfo"][1]["satellites"] = json!(3);
        assert_eq!(replay_csv(&log).unwrap_err().code, "missing_gnss");
    }
}
