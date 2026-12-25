//! A slider or a stepper set to a number: what was asked for ("10%", "7"),
//! what that is on this one, and how it's got there a step at a time when it
//! can't simply be told. Nothing is read or pressed here (mac.rs does that).

use std::time::Duration;

/// What was asked for.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Amount {
    /// Part of the way from its least to its most, 0 to 100.
    Percent(f64),
    /// The number itself, on its own scale.
    Exact(f64),
}

/// "10%", "10 percent", "7", "-3.5", "max". None for anything else: a guess would set something nobody asked for.
pub fn amount(text: &str) -> Option<Amount> {
    let text = text.trim().to_lowercase();
    match text.as_str() {
        "max" | "maximum" | "full" => return Some(Amount::Percent(100.0)),
        "min" | "minimum" => return Some(Amount::Percent(0.0)),
        _ => {}
    }
    let part = ["%", "percent", "per cent"].iter().find_map(|end| text.strip_suffix(end));
    let number: f64 = part.unwrap_or(&text).trim().parse().ok().filter(|number: &f64| number.is_finite())?;
    match part {
        Some(_) => (0.0..=100.0).contains(&number).then_some(Amount::Percent(number)),
        None => Some(Amount::Exact(number)),
    }
}

/// A number as it's said: 0.25, 7, not 7.0 or 0.30000000000000004.
pub fn said(number: f64) -> String {
    let text = format!("{number:.3}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// A number as it's written into a field: every figure of it, and none a computer made up (2500, 0.0001, 0.3).
pub fn written(number: f64) -> String {
    let text = format!("{number:.10}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text == "-0" { "0".into() } else { text.to_string() }
}

/// What the amount is on a control that goes from `low` to `high`. A number off its scale is refused rather than put
/// at the end of it: "set it to 10" on a slider that goes from 0 to 1 is almost surely ten per cent, and full is not that.
pub fn target(amount: Amount, low: Option<f64>, high: Option<f64>) -> Result<f64, String> {
    let range = low.zip(high).filter(|(low, high)| high > low);
    match (amount, range) {
        (Amount::Percent(part), Some((low, high))) => Ok(low + (high - low) * part / 100.0),
        (Amount::Percent(_), None) => Err("it doesn't say how far it goes, so a percent means nothing on it: give a number".into()),
        (Amount::Exact(number), Some((low, high))) if number < low || number > high => {
            Err(format!("it goes from {} to {}: give a number in that, or a percent like 10%", said(low), said(high)))
        }
        (Amount::Exact(number), _) => Ok(number),
    }
}

/// Whether it's at that very number, but for how numbers are kept (a 32-bit slider holds a third as 0.33333334). What
/// tells a control already there from one a step off: until 2026-12-24 a hundredth of its range did, so a stepper from
/// 0 to 100 at 6, asked for 7, was called done and never touched. However large the number, that's never as much as half of
/// one, nor of a hundredth on account of its range alone: 2026-12-24, 20,000,000 was as good as 20,000,001, and 5 as 5.01.
pub fn same(now: f64, goal: f64, low: Option<f64>, high: Option<f64>) -> bool {
    let scale = low.zip(high).map(|(low, high)| (high - low) / 1e5).filter(|part| *part > 0.0).unwrap_or(1e-6).min(0.004);
    (now - goal).abs() <= scale.max((goal.abs() * 1e-7).min(0.49)) + 1e-9
}

/// Whether a control told its number took it, as near as it rounds: within a hundredth of the range for a slider; never
/// as much as half of one on a scale of whole numbers. A stepper is at the number or it isn't.
pub fn took(now: f64, goal: f64, low: Option<f64>, high: Option<f64>, slider: bool) -> bool {
    let Some((low_end, high_end)) = low.zip(high).filter(|(low, high)| high > low && slider) else { return same(now, goal, low, high) };
    let whole = [goal, low_end, high_end].iter().all(|number| number.fract() == 0.0);
    let near = (high_end - low_end) / 100.0;
    same(now, goal, low, high) || (now - goal).abs() <= if whole { near.min(0.49) } else { near }
}

/// Where stepping came to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Stepped {
    pub value: f64,
    pub steps: usize,
    /// As near as it goes: there, or the steps either side are both further off.
    pub nearest: bool,
}

/// How long stepping goes on: `steps` in all, and `looks` at it for each one to show, before it's taken not to have moved.
#[derive(Debug, Clone, Copy)]
pub struct Patience {
    pub steps: usize,
    pub looks: usize,
}

/// Stepped towards `goal`: `read` says where it is, `step` moves it up (true) or down and says whether it was taken,
/// `rest` waits a little between looks (a page answers a step when its own scripts are done: 40 ms on many). Ends when
/// it's there, has gone past (back one, if where it was is nearer), hasn't moved twice running, or has moved the wrong
/// way. None when it can't be read.
pub fn step_towards(goal: f64, there: impl Fn(f64) -> bool, patience: Patience, mut read: impl FnMut() -> Option<f64>, mut step: impl FnMut(bool) -> bool, mut rest: impl FnMut()) -> Option<Stepped> {
    let mut now = read()?;
    let mut moved = |from: f64, late: bool| {
        let mut after = from;
        for _ in 0..patience.looks * if late { 2 } else { 1 } {
            rest();
            after = read()?;
            if (after - from).abs() >= 1e-9 {
                break;
            }
        }
        Some(after)
    };
    // `late`: a step hadn't shown when the next was taken, so one may be on its way still, and what's read
    // isn't the end: from then on each is waited for twice as long.
    let (mut steps, mut still, mut late, mut backed) = (0, 0, false, false);
    loop {
        if there(now) {
            if late {
                let after = moved(now, true).unwrap_or(now);
                if after != now {
                    now = after;
                    continue;
                }
            }
            return Some(Stepped { value: now, steps, nearest: true });
        }
        let up = goal > now;
        if steps >= patience.steps || still >= 2 || !step(up) {
            return Some(Stepped { value: now, steps, nearest: false });
        }
        steps += 1;
        let Some(after) = moved(now, late) else { return Some(Stepped { value: now, steps, nearest: false }) };
        if (after - now).abs() < 1e-9 {
            still += 1;
            late = true;
            continue;
        }
        let past = (after > goal) == up && !there(after);
        // Past it by a step that was late, and perhaps by the next one too: that says nothing of what one does.
        if past && late {
            let rested = moved(after, true).unwrap_or(after);
            if still > 0 || rested != after {
                still = 0;
                now = rested;
                continue;
            }
        }
        still = 0;
        if (after - goal).abs() > (now - goal).abs() {
            // Further off than it was: back to where it was. That's as near as it goes only if this went past the goal.
            let back = step(!up);
            let value = if back { moved(after, late) } else { None }.unwrap_or(after);
            return Some(Stepped { value, steps: steps + usize::from(back), nearest: past && back && value != after });
        }
        now = after;
        if past {
            // Two late steps come at once look like one long one: a step back, once, says which it was. 12 was asked for,
            // and 13 was called there (2026-12-24).
            if late && !backed {
                backed = true;
                continue;
            }
            return Some(Stepped { value: now, steps, nearest: true });
        }
    }
}

/// Where a control has come to rest: read until two looks, a `rest` apart, agree, `looks` at most. What's reported is
/// never what was read before the last step showed.
pub fn settled<T: PartialEq>(looks: usize, mut read: impl FnMut() -> Option<T>, mut rest: impl FnMut()) -> Option<T> {
    let mut now = read()?;
    for _ in 0..looks {
        rest();
        let after = read()?;
        if after == now {
            break;
        }
        now = after;
    }
    Some(now)
}

/// The most steps a slider is taken towards what was asked for, and how long that may take: a step on some is a
/// hundredth of the way, and the voice waits on the answer.
const STEPS: usize = 300;
const STEPS_TIME: Duration = Duration::from_secs(3);
/// Looks at a slider just told its number, in ms after one another: some glide to where they were told to go.
const TOLD_LOOKS_MS: [u64; 6] = [0, 20, 40, 80, 120, 160];
/// Between looks for a step to show, and how many looks before it's taken not to have moved: a page that redraws, or
/// seeks, on each one shows it when that's done. Until 2026-12-24 one look 15 ms after was all, and a page that took 40
/// was given up on after two steps, with where it was before them reported as where it ended.
const STEP_REST: Duration = Duration::from_millis(15);
const STEP_LOOKS: usize = 20;
/// Between the looks that must agree before it's said where a slider ended, and the most of them.
const SETTLE_REST: Duration = Duration::from_millis(80);
const SETTLE_LOOKS: usize = 8;

/// A control that holds a number, however it's reached.
pub trait Control {
    fn read(&self) -> Option<f64>;
    /// Told its number outright; false when it takes none.
    fn tell(&self, number: f64) -> bool;
    /// Up a step (true) or down; false when it isn't taken.
    fn step(&self, up: bool) -> bool;
    fn rest(&self, time: Duration);
    fn clock(&self) -> Duration;
}

/// Where a control came to, and how: told ("value"), stepped ("steps") or, as it was there or never moved, neither.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Came {
    pub value: f64,
    pub landed: bool,
    pub via: Option<&'static str>,
    pub steps: usize,
}

/// Why there's no saying where a control is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Unsaid {
    /// It never said, so nothing was done to it.
    Unread,
    /// It took the number and then said nothing, so it was given back the one it had.
    PutBack(f64),
    /// Something was done to it, and it doesn't say where that left it.
    Lost,
}

/// Brings a control to `goal`: told it where it takes a number; else, and where that left it off, stepped towards it.
pub fn bring(control: &impl Control, goal: f64, low: Option<f64>, high: Option<f64>, slider: bool) -> Result<Came, Unsaid> {
    let read = || control.read();
    let exactly = |now: f64| same(now, goal, low, high);
    let ended = || settled(SETTLE_LOOKS, read, || control.rest(SETTLE_REST));
    let before = read().ok_or(Unsaid::Unread)?;
    // One that said its number before it was told another, and says none now, may have been emptied by it.
    let put_back = || {
        control.tell(before);
        match ended() {
            Some(now) if same(now, before, low, high) => Unsaid::PutBack(before),
            _ => Unsaid::Lost,
        }
    };
    let mut came = Came { value: before, landed: exactly(before), via: None, steps: 0 };
    if !came.landed && control.tell(goal) {
        // Near counts only for one that moved when told: one that was near already hasn't done anything yet.
        let there = |now: f64| exactly(now) || (now != before && took(now, goal, low, high, slider));
        for wait in TOLD_LOOKS_MS {
            control.rest(Duration::from_millis(wait));
            came.value = read().ok_or_else(put_back)?;
            if there(came.value) {
                break;
            }
        }
        // Still on its way, perhaps: where it stops is what's judged, and said.
        if !exactly(came.value) {
            came.value = ended().ok_or_else(put_back)?;
        }
        came.landed = there(came.value);
        came.via = (came.value != before).then_some("value");
    }
    let until = control.clock() + STEPS_TIME;
    while !came.landed && came.steps < STEPS && control.clock() < until {
        let patience = Patience { steps: STEPS - came.steps, looks: STEP_LOOKS };
        // To the very number, or past it: near enough is for a slider told it, which may round it.
        let stepped = step_towards(goal, exactly, patience, read, |up| control.clock() < until && control.step(up), || control.rest(STEP_REST)).ok_or(Unsaid::Lost)?;
        came.steps += stepped.steps;
        if stepped.steps > 0 {
            came.via = Some("steps");
        }
        came.value = ended().ok_or(Unsaid::Lost)?;
        let stayed = came.value == stepped.value;
        came.landed = exactly(came.value) || (stepped.nearest && stayed);
        // Where it was read to be is where it stays: stepping has done what it can. Else steps showed late: on from there.
        if stepped.steps == 0 || stayed {
            break;
        }
    }
    Ok(came)
}

/// A field on a page that holds its number as words.
pub trait Words {
    /// What it holds ("" when it's empty); None when that can't be read.
    fn words(&self) -> Option<String>;
    /// Its words replaced; false when it doesn't take that.
    fn write(&self, words: &str) -> bool;
    fn rest(&self, time: Duration);
}

/// A percent of a number field's range, whole where its ends are and the range is long enough that it makes no odds: a
/// quantity from 1 to 99 set to 10.8 is a form that won't be sent.
pub fn whole_part(wanted: Amount, goal: f64, low: Option<f64>, high: Option<f64>) -> f64 {
    let long = low.zip(high).is_some_and(|(low, high)| low.fract() == 0.0 && high.fract() == 0.0 && high - low >= 20.0);
    if long && matches!(wanted, Amount::Percent(_)) { goal.round() } else { goal }
}

/// Up to this every whole number is one a page's field can say; past it, only some are.
const SAID_WHOLE: f64 = 16_777_216.0;

/// The number a page's field said, as it was most likely written: Chromium says it in 32 bits, and 19.99 comes as
/// 19.989999771118164. None when many numbers are said that one way, so which it was can't be known.
fn as_written(words: &str, number: f64) -> Option<String> {
    let short = number as f32;
    if number.abs() > SAID_WHOLE {
        return None;
    }
    Some(if f64::from(short) == number { short.to_string() } else { words.to_string() })
}

/// A page's number field set to `goal` by writing it as words, and read back. Chromium takes a number told to one as no
/// words at all: until 2026-12-24 a quantity of 1 set to 7 was emptied, the page was told of it, and all that was said was
/// that it hadn't been set. Never stepped there either: at a hundredth a step, 2500 is never reached. What doesn't take is
/// put back as it was, and either way the error says what the field holds now. Ok(None): writing does nothing to this one.
pub fn write_number(field: &impl Words, goal: f64) -> Result<Option<Came>, String> {
    let number = |words: &str| words.trim().parse::<f64>().ok().filter(|number| number.is_finite());
    let exactly = |words: &str| number(words).is_some_and(|now| (now - goal).abs() <= goal.abs() * 1e-12);
    // As near as the field can say it: until 2026-12-24 19.99 was written, read back in 32 bits, and called refused.
    let is_goal = |words: &str| exactly(words) || number(words).is_some_and(|now| now as f32 == goal as f32);
    let Some(before) = field.words().filter(|words| words.trim().is_empty() || number(words).is_some()) else { return Ok(None) };
    if exactly(&before) && goal.abs() <= SAID_WHOLE {
        return Ok(Some(Came { value: goal, landed: true, via: None, steps: 0 }));
    }
    // Written, and read until it's as it should be, or has come to rest as something else.
    let put = |words: &str, there: &dyn Fn(&str) -> bool| {
        if !field.write(words) {
            return None;
        }
        for wait in TOLD_LOOKS_MS {
            field.rest(Duration::from_millis(wait));
            if field.words().is_some_and(|now| there(&now)) {
                break;
            }
        }
        Some(settled(SETTLE_LOOKS, || field.words(), || field.rest(SETTLE_REST)))
    };
    let Some(came) = put(&written(goal), &is_goal) else { return Ok(None) };
    if came.as_deref().is_some_and(is_goal) {
        return Ok(Some(Came { value: goal, landed: true, via: Some("value"), steps: 0 }));
    }
    let holds = |words: &str| match number(words) {
        Some(now) => format!("at {}", as_written(words.trim(), now).unwrap_or_else(|| format!("about {}", words.trim()))),
        None => "empty".to_string(),
    };
    // One that says 0 whatever it holds hasn't said what it held.
    if came.as_deref() == Some(before.as_str()) && number(&before) == Some(0.0) {
        return Ok(None);
    }
    // One that still reads as it did is given its words back as well: it may show another number than it holds.
    let old = if before.trim().is_empty() { Some(before.clone()) } else { number(&before).and_then(|was| as_written(before.trim(), was)) };
    let Some(old) = old else {
        return Err(format!("it wouldn't take {}: it was {}, and can't be put back to the very number it was, so look at it", written(goal), holds(&before)));
    };
    let after = put(&old, &|now| now == before).flatten();
    let turned = came.as_deref().map_or("then didn't say what it held".to_string(), |came| format!("was {} instead", holds(came)));
    match after {
        Some(after) if after == before && came.as_deref() == Some(before.as_str()) => Ok(None),
        Some(after) if after == before => Err(format!("it wouldn't take {} and {turned}, so it was put back as it was: {}", written(goal), holds(&before))),
        Some(after) => Err(format!("it wouldn't take {}, and it couldn't be put back as it was ({}): it's {} now", written(goal), holds(&before), holds(&after))),
        None => Err(format!("it was told {} (it was {}) and doesn't say what it holds now: look at it again", written(goal), holds(&before))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[test]
    fn an_amount_is_a_number_or_a_percent_and_nothing_else() {
        assert_eq!(amount("10%"), Some(Amount::Percent(10.0)));
        assert_eq!(amount(" 12.5 percent "), Some(Amount::Percent(12.5)));
        assert_eq!(amount("7"), Some(Amount::Exact(7.0)));
        assert_eq!(amount("-3.5"), Some(Amount::Exact(-3.5)));
        assert_eq!(amount("max"), Some(Amount::Percent(100.0)));
        for nonsense in ["", "%", "120%", "ten", "10 to 20", "inf", "nan"] {
            assert_eq!(amount(nonsense), None, "{nonsense:?}");
        }
    }

    #[test]
    fn a_percent_is_of_its_range_and_a_number_off_its_scale_is_refused() {
        assert_eq!(target(Amount::Percent(10.0), Some(0.0), Some(1.0)), Ok(0.1));
        assert_eq!(target(Amount::Percent(50.0), Some(-20.0), Some(20.0)), Ok(0.0));
        assert_eq!(target(Amount::Exact(7.0), None, None), Ok(7.0));
        assert!(target(Amount::Exact(10.0), Some(0.0), Some(1.0)).unwrap_err().contains("from 0 to 1"));
        assert!(target(Amount::Percent(10.0), None, None).is_err());
        assert_eq!(said(0.1 + 0.2), "0.3");
        assert_eq!(said(100.0), "100");
    }

    const ENDS: (Option<f64>, Option<f64>) = (Some(0.0), Some(100.0));

    #[test]
    fn one_off_is_never_there() {
        let there = |now, goal, low, high| same(now, goal, Some(low), Some(high));
        assert!(!there(6.0, 7.0, 0.0, 100.0));
        assert!(!there(5.0, 10.0, 0.0, 1000.0));
        assert!(!there(2023.0, 2024.0, 1900.0, 2100.0));
        assert!(!there(99_999.0, 100_000.0, 0.0, 1_000_000.0));
        assert!(!there(9.0, 9.4, 0.0, 100.0));
        assert!(there(0.333_333_34, 1.0 / 3.0, 0.0, 1.0));
        assert!(there(100_000.004, 100_000.0, 0.0, 1_000_000.0), "as near as 32 bits hold it");
        // However large the number, or long the range: one off, or a hundredth, isn't there (2026-12-24).
        assert!(!there(20_000_000.0, 20_000_001.0, 0.0, 100_000_000.0));
        assert!(!there(3_000_000_000.0, 3_000_000_001.0, 0.0, 4_000_000_000.0));
        assert!(!there(5.0, 5.01, 0.0, 1000.0));
        assert!(same(7.0, 7.0, None, None) && !same(6.99, 7.0, None, None));
    }

    #[test]
    fn a_number_told_is_taken_as_near_as_a_slider_rounds_it() {
        let took = |now, goal, low, high, slider| took(now, goal, Some(low), Some(high), slider);
        assert!(took(0.105, 0.1, 0.0, 1.0, true));
        assert!(took(10.3, 10.0, 0.0, 100.0, true));
        assert!(!took(9.0, 10.0, 0.0, 100.0, true), "a whole one off on a scale of whole numbers");
        assert!(!took(2023.0, 2024.0, 1900.0, 2100.0, true));
        assert!(!took(0.105, 0.1, 0.0, 1.0, false), "a stepper is there or it isn't");
        assert!(took(7.0, 7.0, 0.0, 100.0, false));
    }

    /// Stepped on a control that shows each step `lag` looks after it's taken.
    fn slider(start: f64, by: f64, low: f64, high: f64, goal: f64, steps: usize, lag: usize) -> (Stepped, f64) {
        let at = Cell::new(start);
        let clock = Cell::new(0usize);
        let coming: RefCell<Vec<(usize, f64)>> = RefCell::default();
        let arrive = || {
            coming.borrow_mut().retain(|&(due, by)| {
                let here = due <= clock.get();
                if here {
                    at.set((at.get() + by).clamp(low, high));
                }
                !here
            });
            at.get()
        };
        let came = step_towards(
            goal,
            |now| same(now, goal, Some(low), Some(high)),
            Patience { steps, looks: 20 },
            || Some(arrive()),
            |up| {
                coming.borrow_mut().push((clock.get() + lag, if up { by } else { -by }));
                true
            },
            || clock.set(clock.get() + 1),
        )
        .unwrap();
        clock.set(clock.get() + 1000);
        (came, arrive())
    }

    #[test]
    fn stepping_stops_as_near_as_it_goes() {
        for lag in [0, 1, 3, 8] {
            let (came, at) = slider(50.0, 5.0, 0.0, 100.0, 10.0, 100, lag);
            assert_eq!((came.value, came.steps, came.nearest, at), (10.0, 8, true, 10.0));
            // Steps of 7 from 0 to 100, asked for 33: 35 is nearer than 28, and it's left there.
            let (came, at) = slider(0.0, 7.0, 0.0, 100.0, 33.0, 100, lag);
            assert_eq!((came.value, came.nearest, at), (35.0, true, 35.0));
            // Asked for 30: past it at 35, and 28 was nearer, so back one.
            let (came, at) = slider(0.0, 7.0, 0.0, 100.0, 30.0, 100, lag);
            assert_eq!((came.value, came.nearest, at), (28.0, true, 28.0));
            // One step is a step, however small beside the range.
            let (came, at) = slider(6.0, 1.0, 0.0, 100.0, 7.0, 100, lag);
            assert_eq!((came.value, came.steps, at), (7.0, 1, 7.0));
        }
    }

    #[test]
    fn a_step_that_shows_after_the_next_was_taken_is_not_mistaken_for_a_big_one() {
        // Each shows 25 looks after, and 20 are waited: the first is taken not to have moved it, and a second goes in.
        let (came, at) = slider(0.0, 1.0, 0.0, 100.0, 30.0, 100, 25);
        assert_eq!((came.value, came.nearest, at), (30.0, true, 30.0));
        let (came, at) = slider(0.0, 1.0, 0.0, 100.0, 1.0, 100, 25);
        assert_eq!((came.value, came.nearest, at), (1.0, true, 1.0));
        // Coarse as well: as near as it goes, and it's said that it is.
        let (came, at) = slider(0.0, 7.0, 0.0, 100.0, 30.0, 100, 25);
        assert_eq!((came.value, came.nearest, at), (28.0, true, 28.0));
    }

    #[test]
    fn stepping_never_goes_on_for_ever_and_says_where_it_ended() {
        let (came, _) = slider(0.0, 1.0, 0.0, 1000.0, 900.0, 60, 0);
        assert_eq!((came.value, came.steps, came.nearest), (60.0, 60, false));
        let there = |now: f64| same(now, 5.0, ENDS.0, ENDS.1);
        let patience = Patience { steps: 50, looks: 3 };
        // One that takes the step and doesn't move.
        let stuck = step_towards(5.0, there, patience, || Some(1.0), |_| true, || ()).unwrap();
        assert_eq!((stuck.value, stuck.steps, stuck.nearest), (1.0, 2, false));
        // One that refuses to step, one that goes the wrong way, and one that can't be read.
        assert_eq!(step_towards(5.0, there, patience, || Some(1.0), |_| false, || ()).unwrap().steps, 0);
        let at = Cell::new(3.0);
        let wrong = step_towards(5.0, there, patience, || Some(at.get()), |up| { at.set(at.get() + if up { -1.0 } else { 1.0 }); true }, || ()).unwrap();
        assert_eq!((wrong.value, wrong.nearest), (3.0, false), "put back, and not claimed");
        assert_eq!(step_towards(5.0, there, patience, || None, |_| true, || ()), None);
    }

    #[test]
    fn it_is_read_till_it_comes_to_rest() {
        let looks = Cell::new(0);
        let glide = || { looks.set(looks.get() + 1); Some(f64::from(looks.get().min(6))) };
        assert_eq!(settled(20, glide, || ()), Some(6.0));
        looks.set(0);
        assert_eq!(settled(2, glide, || ()), Some(3.0), "not for ever");
        assert_eq!(settled(5, || None::<f64>, || ()), None);
    }

    /// A made-up control: what telling it a number does, how far a step goes, and how long either takes to show.
    struct Made {
        at: Cell<f64>,
        ends: (f64, f64),
        /// What it makes of a number it's told; None when it takes none.
        told: Option<fn(f64) -> f64>,
        by: f64,
        lag_ms: u64,
        coming: RefCell<Vec<(u64, f64)>>,
        ms: Cell<u64>,
    }

    fn made(at: f64, ends: (f64, f64), told: Option<fn(f64) -> f64>, by: f64, lag_ms: u64) -> Made {
        Made { at: Cell::new(at), ends, told, by, lag_ms, coming: RefCell::default(), ms: Cell::new(0) }
    }

    impl Control for Made {
        fn read(&self) -> Option<f64> {
            self.coming.borrow_mut().retain(|&(due, by)| {
                let here = due <= self.ms.get();
                if here {
                    self.at.set((self.at.get() + by).clamp(self.ends.0, self.ends.1));
                }
                !here
            });
            Some(self.at.get())
        }
        fn tell(&self, number: f64) -> bool {
            self.told.map(|told| self.at.set(told(number))).is_some()
        }
        // A page works through its steps one after another, each taking as long.
        fn step(&self, up: bool) -> bool {
            let mut coming = self.coming.borrow_mut();
            let from = coming.last().map_or(0, |&(due, _)| due).max(self.ms.get());
            coming.push((from + self.lag_ms, if up { self.by } else { -self.by }));
            true
        }
        fn rest(&self, time: Duration) {
            self.ms.set(self.ms.get() + time.as_millis() as u64);
        }
        fn clock(&self) -> Duration {
            Duration::from_millis(self.ms.get())
        }
    }

    /// Brought there, and then where it really is once everything has shown.
    fn brought(control: Made, goal: f64, slider: bool) -> (Came, f64) {
        let came = bring(&control, goal, Some(control.ends.0), Some(control.ends.1), slider).unwrap();
        control.rest(Duration::from_secs(60));
        (came, control.read().unwrap())
    }

    #[test]
    fn a_control_near_the_number_is_still_taken_to_it() {
        let simple: Option<fn(f64) -> f64> = Some(|number| number);
        for told in [simple, None] {
            let via = Some(if told.is_some() { "value" } else { "steps" });
            for (at, ends, goal, slider) in [(6.0, (0.0, 100.0), 7.0, false), (5.0, (0.0, 1000.0), 10.0, false), (2023.0, (1900.0, 2100.0), 2024.0, true), (9.0, (0.0, 100.0), 10.0, true)] {
                let (came, really) = brought(made(at, ends, told, 1.0, 0), goal, slider);
                assert_eq!((came.value, came.landed, came.via, really), (goal, true, via, goal), "{at} to {goal}");
            }
        }
        // There already: nothing's done to it.
        assert_eq!(brought(made(7.0, (0.0, 100.0), simple, 1.0, 0), 7.0, false).0, Came { value: 7.0, landed: true, via: None, steps: 0 });
        // One that takes the number and stays as it was isn't called set, near as it is.
        let (came, _) = brought(made(0.105, (0.0, 1.0), Some(|_| 0.105), 0.0, 0), 0.1, true);
        assert!(!came.landed, "{came:?}");
        // One that rounds what it's told is.
        let (came, _) = brought(made(0.6, (0.0, 1.0), Some(|_| 0.104), 0.1, 0), 0.1, true);
        assert_eq!((came.value, came.landed, came.via), (0.104, true, Some("value")));
    }

    #[test]
    fn a_page_slow_to_answer_is_waited_for_and_where_it_ends_is_said() {
        for lag in [40, 90, 120, 250] {
            let (came, really) = brought(made(0.0, (0.0, 100.0), None, 1.0, lag), 10.0, true);
            assert_eq!((came.value, came.landed, really), (10.0, true, 10.0), "{lag} ms");
        }
        // Too far for the time there is: it says so, and where it got to.
        let (came, really) = brought(made(0.0, (0.0, 100.0), None, 1.0, 120), 90.0, true);
        assert!(!came.landed && came.value == really && really > 10.0, "{came:?}, is at {really}");
    }

    #[test]
    fn one_off_at_a_large_number_is_still_stepped() {
        let (came, really) = brought(made(20_000_000.0, (0.0, 100_000_000.0), None, 1.0, 0), 20_000_001.0, false);
        assert_eq!((came.value, came.landed, came.via, really), (20_000_001.0, true, Some("steps"), 20_000_001.0));
    }

    /// A control that says nothing once it's been told a number, but for the ones it `keeps`.
    struct Emptied {
        at: Cell<Option<f64>>,
        keeps: Option<f64>,
    }
    impl Control for Emptied {
        fn read(&self) -> Option<f64> {
            self.at.get()
        }
        fn tell(&self, number: f64) -> bool {
            self.at.set(self.keeps.filter(|keeps| *keeps == number));
            true
        }
        fn step(&self, _: bool) -> bool {
            false
        }
        fn rest(&self, _: Duration) {}
        fn clock(&self) -> Duration {
            Duration::ZERO
        }
    }

    #[test]
    fn a_control_emptied_by_a_number_is_given_its_own_back_and_never_called_untouched() {
        let told = |keeps| {
            let control = Emptied { at: Cell::new(Some(3.0)), keeps };
            (bring(&control, 7.0, None, None, false), control.at.get())
        };
        assert_eq!(told(Some(3.0)), (Err(Unsaid::PutBack(3.0)), Some(3.0)));
        assert_eq!(told(None), (Err(Unsaid::Lost), None));
        let silent = Emptied { at: Cell::new(None), keeps: None };
        assert_eq!(bring(&silent, 7.0, None, None, false), Err(Unsaid::Unread));
    }

    /// A page's number field: what it makes of what's written in it, and every write.
    struct Field {
        holds: RefCell<Option<String>>,
        makes: fn(&str) -> Option<String>,
        wrote: RefCell<Vec<String>>,
    }
    impl Words for Field {
        fn words(&self) -> Option<String> {
            self.holds.borrow().clone()
        }
        fn write(&self, words: &str) -> bool {
            self.wrote.borrow_mut().push(words.into());
            let now = (self.makes)(words);
            // "=": as it was.
            if now.as_deref() != Some("=") {
                *self.holds.borrow_mut() = now;
            }
            true
        }
        fn rest(&self, _: Duration) {}
    }
    fn field(holds: &str, makes: fn(&str) -> Option<String>) -> Field {
        Field { holds: RefCell::new(Some(holds.into())), makes, wrote: RefCell::default() }
    }

    #[test]
    fn a_page_s_number_field_is_written_as_words() {
        for (from, goal, words) in [("1", 7.0, "7"), ("", 7.0, "7"), ("5", 5.01, "5.01"), ("100", 2500.0, "2500"), ("1", 0.0001, "0.0001"), ("20000000", 20_000_001.0, "20000001"), ("1", -3.5, "-3.5"), ("1", 0.1 + 0.2, "0.3")] {
            let made = field(from, |words| Some(words.into()));
            let came = write_number(&made, words.parse().unwrap()).unwrap().unwrap();
            assert_eq!((came.value, came.landed, came.via), (words.parse().unwrap(), true, Some("value")), "{from:?} to {goal}");
            assert_eq!((written(goal).as_str(), made.wrote.borrow().as_slice()), (words, &[words.to_string()][..]));
        }
        // At it already, however that's written: left alone.
        let there = field("7.0", |words| Some(words.into()));
        assert_eq!(write_number(&there, 7.0).unwrap().unwrap().via, None);
        assert!(there.wrote.borrow().is_empty());
        // Words that are no number aren't written over.
        let words = field("two", |words| Some(words.into()));
        assert_eq!(write_number(&words, 7.0), Ok(None));
        assert!(words.wrote.borrow().is_empty());
        assert_eq!(written(-0.0), "0");
    }

    #[test]
    fn a_field_that_won_t_take_a_number_is_never_left_emptied_without_a_word() {
        // Emptied by any but the one it had, or held to ten: put back, and it's said.
        let empties = field("5", |words| Some(if words == "5" { "5".into() } else { String::new() }));
        let said = write_number(&empties, 50.0).unwrap_err();
        assert!(said.contains("wouldn't take 50 and was empty instead") && said.contains("put back as it was: at 5"), "{said}");
        assert_eq!(empties.words().as_deref(), Some("5"));
        let clamps = field("5", |words| Some(words.parse::<f64>().unwrap().min(10.0).to_string()));
        assert!(write_number(&clamps, 50.0).unwrap_err().contains("was at 10 instead"));
        assert_eq!(clamps.words().as_deref(), Some("5"));
        // It was empty: so it is again.
        let blank = field("", |words| Some(if words.is_empty() { "" } else { "10" }.into()));
        assert!(write_number(&blank, 50.0).unwrap_err().contains("put back as it was: empty"));
        // It can't be put back, or read: what it holds now is said, or that nobody knows.
        assert!(write_number(&field("5", |_| Some(String::new())), 50.0).unwrap_err().contains("couldn't be put back as it was (at 5): it's empty now"));
        assert!(write_number(&field("5", |_| None), 50.0).unwrap_err().contains("doesn't say what it holds now"));
        // One that writing does nothing to is for stepping.
        let still = field("5", |_| Some("=".into()));
        assert_eq!(write_number(&still, 50.0), Ok(None));
        assert_eq!(still.words().as_deref(), Some("5"));
    }

    /// As Chromium says what a field holds: in 32 bits.
    struct Said(Field);
    impl Words for Said {
        fn words(&self) -> Option<String> {
            self.0.words().map(|words| words.parse::<f64>().map_or(words, |number| f64::from(number as f32).to_string()))
        }
        fn write(&self, words: &str) -> bool {
            self.0.write(words)
        }
        fn rest(&self, _: Duration) {}
    }

    #[test]
    fn a_number_a_page_says_in_32_bits_is_taken_and_put_back_as_it_was_written() {
        for (from, goal) in [("5", 19.99), ("7.5", 3.3), ("5", 0.1), ("5", 20_000_001.0), ("20000000", 20_000_001.0), ("", 4_155_550_123.0)] {
            let page = Said(field(from, |words| Some(words.into())));
            let came = write_number(&page, goal).unwrap().unwrap();
            assert!(came.landed && came.value == goal, "{from:?} to {goal}");
            assert_eq!(page.0.words(), Some(written(goal)));
        }
        let clamps = Said(field("19.99", |words| Some(words.parse::<f64>().unwrap().min(100.0).to_string())));
        assert!(write_number(&clamps, 500.0).unwrap_err().contains("put back as it was: at 19.99"));
        assert_eq!(clamps.0.words().as_deref(), Some("19.99"));
        // Many numbers are said that way: which it was isn't known, and none is written over it.
        let long = Said(field("4155550123", |words| Some(if words == "5" { "4155550123" } else { words }.into())));
        assert!(write_number(&long, 5.0).unwrap_err().contains("can't be put back to the very number"));
        assert_eq!(long.0.words().as_deref(), Some("4155550123"));
    }

    #[test]
    fn a_percent_of_a_long_whole_range_is_whole() {
        let part = |percent, low, high| whole_part(Amount::Percent(percent), target(Amount::Percent(percent), Some(low), Some(high)).unwrap(), Some(low), Some(high));
        assert_eq!(part(10.0, 1.0, 99.0), 11.0);
        assert_eq!(part(10.0, 0.0, 1.0), 0.1);
        assert_eq!(whole_part(Amount::Exact(2.5), 2.5, Some(0.0), Some(100.0)), 2.5);
    }
}
