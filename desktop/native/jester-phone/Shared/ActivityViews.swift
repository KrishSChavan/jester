import SwiftUI
import WidgetKit

/*
 * How his Live Activities look (the user's pick, 2026-12-08: Nightshade): dark, his orb on the left, the countdown in
 * his lilac, and a thin edge coloured by kind, as the phone's cards are. On the lock screen, and in the Dynamic Island
 * of their 14 Pro (JesterActivities.swift puts these together). Drawn from what his server says (JesterActivity.swift);
 * the app draws them too, to check them (LiveActivities.swift drawAll).
 */

/** What's said and shown for one, from its kind and state. */
struct ActivityLook {
    let kind: String
    let state: JesterActivityAttributes.ContentState
    let stale: Bool

    var edge: Color { Nightshade.edge(kind) }
    var ringing: Bool { state.state == "ringing" || (stale && kind == "timer" && state.state == "running") }
    var finished: Bool { ["done", "failed"].contains(state.state) }
    /** A countdown to show: a timer running, a reminder coming. */
    var countdown: ClosedRange<Date>? {
        guard !ringing, !finished, let end = state.endDate, end > .now else { return nil }
        if kind == "timer" || (kind == "reminder" && state.state == "soon") { return Date.now...end }
        return nil
    }

    /** The line under the title. */
    var subtitle: String {
        if !state.detail.isEmpty && !(kind == "timer" && state.state == "running") { return state.detail }
        switch kind {
        case "timer": return ringing ? "Time’s up" : finished ? "Done" : "Timer"
        case "reminder": return ringing ? "Reminder" : "Reminder"
        case "task": return finished ? (state.state == "done" ? "Done" : "Didn’t work") : "Working on it"
        case "question": return "Jester’s waiting on you"
        default: return ""
        }
    }
}

// MARK: His orb

/** His orb, small: a ring of light round a dark middle, in the colour of what it is. */
struct OrbGlyph: View {
    var color: Color
    var size: CGFloat = 34

    var body: some View {
        ZStack {
            Circle()
                .fill(RadialGradient(colors: [color.opacity(0.42), Nightshade.ground.opacity(0.0)], center: .center, startRadius: 0, endRadius: size * 0.62))
            Circle()
                .strokeBorder(color.opacity(0.9), lineWidth: max(1, size / 28))
            ForEach(0..<10, id: \.self) { index in
                Circle()
                    .fill(color.opacity(0.35 + 0.065 * Double(index)))
                    .frame(width: size * 0.085, height: size * 0.085)
                    .offset(y: -size * 0.27)
                    .rotationEffect(.degrees(Double(index) * 36))
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: The lock screen

/** On the lock screen (and the banner on a phone with no island). */
struct ActivityLockScreen: View {
    let id: String
    let look: ActivityLook

    init(id: String, kind: String, state: JesterActivityAttributes.ContentState, stale: Bool = false) {
        self.id = id
        look = ActivityLook(kind: kind, state: state, stale: stale)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 12) {
                OrbGlyph(color: look.edge, size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(look.state.title)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Nightshade.text)
                        .lineLimit(look.kind == "question" ? 2 : 1)
                    Subtitle(look: look)
                }
                Spacer(minLength: 8)
                Trailing(look: look, big: true)
            }
            Actions(id: id, look: look)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .overlay(ContainerRelativeShape().strokeBorder(look.edge.opacity(0.85), lineWidth: 1))
    }
}

/** The line under its title: a reminder's time and the timer's end say themselves in the phone's own clock. */
struct Subtitle: View {
    let look: ActivityLook

    var body: some View {
        Group {
            if look.kind == "reminder", look.state.state == "soon", let end = look.state.endDate {
                Text("at \(end, style: .time)")
            } else if look.kind == "timer", look.state.state == "running", !look.ringing, let end = look.state.endDate {
                Text("Timer · ends \(end, style: .time)")
            } else {
                Text(look.subtitle)
            }
        }
        .font(.system(size: 13))
        .foregroundStyle(look.ringing ? look.edge : Nightshade.dim)
        .lineLimit(2)
    }
}

/** At its right: the time left, the time it's been going, or how it ended. */
struct Trailing: View {
    let look: ActivityLook
    var big = false

    var body: some View {
        if let left = look.countdown {
            Text(timerInterval: left, countsDown: true)
                .font(.system(size: big ? 28 : 15, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(Nightshade.orb)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: big ? 110 : 52, alignment: .trailing)
        } else if look.ringing {
            Image(systemName: "bell.fill").font(.system(size: big ? 20 : 13, weight: .semibold)).foregroundStyle(look.edge)
        } else if look.kind == "task", look.state.state == "doing", let since = look.state.startDate {
            Text(since, style: .timer)
                .font(.system(size: big ? 17 : 13, weight: .medium, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(Nightshade.warn)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: big ? 70 : 44, alignment: .trailing)
        } else if look.finished {
            Image(systemName: look.state.state == "done" ? "checkmark.circle.fill" : "xmark.circle.fill")
                .font(.system(size: big ? 22 : 14))
                .foregroundStyle(look.state.state == "done" ? Nightshade.ok : Nightshade.bad)
        } else if look.kind == "question" {
            Image(systemName: "questionmark.bubble.fill").font(.system(size: big ? 20 : 13)).foregroundStyle(look.edge)
        } else {
            EmptyView()
        }
    }
}

/** Its buttons, under it: what can be done from the lock screen, as the user chose. */
struct Actions: View {
    let id: String
    let look: ActivityLook

    var body: some View {
        switch look.kind {
        case "timer":
            if look.finished {
                EmptyView()
            } else {
                HStack(spacing: 10) {
                    if !look.ringing, let span = look.state.span {
                        ProgressView(timerInterval: span, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
                            .tint(Nightshade.orb)
                    } else {
                        Spacer(minLength: 0)
                    }
                    if look.state.stop {
                        Button(intent: StopActivityIntent(id: id)) { Text("Stop").frame(minWidth: 54) }
                            .buttonStyle(.borderedProminent)
                            .tint(look.ringing ? Nightshade.orb : Nightshade.raised)
                            .foregroundStyle(look.ringing ? Nightshade.ground : Nightshade.text)
                            .font(.system(size: 14, weight: .semibold))
                    }
                }
            }
        case "reminder":
            if look.ringing {
                HStack(spacing: 10) {
                    Button(intent: SnoozeActivityIntent(id: id)) { Text("Snooze 10 min").frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered)
                        .tint(Nightshade.dim)
                    Button(intent: DoneActivityIntent(id: id)) { Text("Done").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent)
                        .tint(Nightshade.orb)
                        .foregroundStyle(Nightshade.ground)
                }
                .font(.system(size: 14, weight: .semibold))
            } else {
                EmptyView()
            }
        case "task":
            if look.state.stop && look.state.state == "doing" {
                HStack {
                    Spacer(minLength: 0)
                    Button(intent: StopActivityIntent(id: id)) { Text("Stop").frame(minWidth: 54) }
                        .buttonStyle(.bordered)
                        .tint(Nightshade.warn)
                        .font(.system(size: 14, weight: .semibold))
                }
            } else {
                EmptyView()
            }
        case "question":
            if (1...3).contains(look.state.options.count) {
                HStack(spacing: 8) {
                    // "Yes" filled, in the question's rose; "No" and his choices outlined in it.
                    ForEach(Array(look.state.options.enumerated()), id: \.offset) { _, option in
                        if option.caseInsensitiveCompare("Yes") == .orderedSame {
                            Button(intent: AnswerActivityIntent(id: id, choice: option)) { Text(option).lineLimit(1).frame(maxWidth: .infinity) }
                                .buttonStyle(.borderedProminent)
                                .tint(Nightshade.bad)
                                .foregroundStyle(Nightshade.ground)
                        } else {
                            Button(intent: AnswerActivityIntent(id: id, choice: option)) { Text(option).lineLimit(1).frame(maxWidth: .infinity) }
                                .buttonStyle(.bordered)
                                .tint(Nightshade.bad)
                        }
                    }
                }
                .font(.system(size: 14, weight: .semibold))
            } else {
                Text("Open Jester to answer").font(.system(size: 13)).foregroundStyle(Nightshade.faint)
            }
        default:
            EmptyView()
        }
    }
}

// MARK: The Dynamic Island

/** Pressed out, the island shows what the lock screen does, a little tighter. */
struct IslandBottom: View {
    let id: String
    let look: ActivityLook

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Subtitle(look: look)
            Actions(id: id, look: look)
        }
    }
}

/** Beside the camera: his orb, in the colour of what it is. */
struct IslandLeading: View {
    let look: ActivityLook
    var body: some View { OrbGlyph(color: look.edge, size: 20) }
}

/** On the island's right, and alone when it's one of two: the time left, or how it stands. */
struct IslandTrailing: View {
    let look: ActivityLook
    var body: some View { Trailing(look: look, big: false) }
}
