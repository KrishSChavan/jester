import ActivityKit
import SwiftUI
import WidgetKit

/*
 * A task Jester's working on this iPhone (Shared/PhoneTaskActivity.swift), as iOS draws it: Nightshade, his orb in the
 * task's amber, turning rose for the countdown before a send, post, payment or delete. Stop while he works; Cancel
 * (and Stop) during a countdown.
 */
struct PhoneTaskLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PhoneTaskAttributes.self) { context in
            PhoneTaskLockScreen(task: context.attributes.task, caption: context.attributes.caption, state: context.state)
                .activityBackgroundTint(Nightshade.ground.opacity(0.94))
                .activitySystemActionForegroundColor(Nightshade.orb)
        } dynamicIsland: { context in
            let state = context.state
            let edge = PhoneTaskLook.edge(state)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    OrbGlyph(color: edge, size: 30).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    PhoneTaskTrailing(state: state, big: true).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.attributes.caption)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Nightshade.text)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(PhoneTaskLook.line(state))
                            .font(.system(size: 13))
                            .foregroundStyle(state.state == "countdown" ? edge : Nightshade.dim)
                            .lineLimit(2)
                        PhoneTaskButtons(task: context.attributes.task, state: state)
                    }
                    .padding(.horizontal, 4)
                }
            } compactLeading: {
                OrbGlyph(color: edge, size: 20)
            } compactTrailing: {
                PhoneTaskTrailing(state: state, big: false)
            } minimal: {
                if state.state == "countdown" || state.finished {
                    PhoneTaskTrailing(state: state, big: false)
                } else {
                    OrbGlyph(color: edge, size: 20)
                }
            }
            .keylineTint(edge)
        }
    }
}

/** What's said and shown, from the state. */
enum PhoneTaskLook {
    static func edge(_ state: PhoneTaskAttributes.ContentState) -> Color {
        state.state == "countdown" ? Nightshade.bad : Nightshade.warn
    }

    /** The line under the title. */
    static func line(_ state: PhoneTaskAttributes.ContentState) -> String {
        switch state.state {
        case "countdown":
            // The 3 seconds are listened to; while the warning's said first, only Cancel stops it (the phone doesn't
            // listen to its own voice).
            if let end = state.countdownDate, end > .now { return "\(state.risky) in 3… Say “stop” or “no”, or tap Cancel." }
            return "\(state.risky) soon. Tap Cancel to stop it."
        case "stopping": return "Stopping…"
        case "done": return state.step.isEmpty ? "Done" : state.step
        case "stopped": return "Stopped"
        case "failed": return state.step.isEmpty ? "Didn’t finish" : state.step
        default: return state.step.isEmpty ? "Working on your iPhone" : state.step
        }
    }
}

/** On the lock screen (and the banner on a phone with no island). */
struct PhoneTaskLockScreen: View {
    let task: String
    let caption: String
    let state: PhoneTaskAttributes.ContentState

    var body: some View {
        let edge = PhoneTaskLook.edge(state)
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 12) {
                OrbGlyph(color: edge, size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(caption)
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Nightshade.text)
                        .lineLimit(1)
                    Text(PhoneTaskLook.line(state))
                        .font(.system(size: 13))
                        .foregroundStyle(state.state == "countdown" ? edge : Nightshade.dim)
                        .lineLimit(2)
                }
                Spacer(minLength: 8)
                PhoneTaskTrailing(state: state, big: true)
            }
            PhoneTaskButtons(task: task, state: state)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .overlay(ContainerRelativeShape().strokeBorder(edge.opacity(0.85), lineWidth: 1))
    }
}

/** At its right: the countdown, the time it's been going, or how it ended. */
struct PhoneTaskTrailing: View {
    let state: PhoneTaskAttributes.ContentState
    var big = false

    var body: some View {
        if state.state == "countdown", let end = state.countdownDate, end > .now {
            Text(timerInterval: Date.now...end, countsDown: true)
                .font(.system(size: big ? 28 : 15, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(Nightshade.bad)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: big ? 80 : 44, alignment: .trailing)
        } else if state.state == "countdown" {
            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: big ? 20 : 13)).foregroundStyle(Nightshade.bad)
        } else if state.finished {
            Image(systemName: state.state == "done" ? "checkmark.circle.fill" : state.state == "stopped" ? "stop.circle.fill" : "xmark.circle.fill")
                .font(.system(size: big ? 22 : 14))
                .foregroundStyle(state.state == "done" ? Nightshade.ok : state.state == "stopped" ? Nightshade.dim : Nightshade.bad)
        } else if let since = state.startDate {
            Text(since, style: .timer)
                .font(.system(size: big ? 17 : 13, weight: .medium, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(Nightshade.warn)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: big ? 70 : 44, alignment: .trailing)
        } else {
            Image(systemName: "hand.tap.fill").font(.system(size: big ? 18 : 12)).foregroundStyle(Nightshade.warn)
        }
    }
}

/** Cancel during a countdown, and Stop while it isn't over. */
struct PhoneTaskButtons: View {
    let task: String
    let state: PhoneTaskAttributes.ContentState

    var body: some View {
        if state.finished || state.state == "stopping" {
            EmptyView()
        } else {
            HStack(spacing: 10) {
                if state.state == "countdown" {
                    Button(intent: CancelPhoneStepIntent(task: task)) { Text("Cancel").frame(maxWidth: .infinity) }
                        .buttonStyle(.borderedProminent)
                        .tint(Nightshade.bad)
                        .foregroundStyle(Nightshade.ground)
                } else {
                    Spacer(minLength: 0)
                }
                Button(intent: StopPhoneTaskIntent(task: task)) { Text("Stop").frame(minWidth: 54) }
                    .buttonStyle(.bordered)
                    .tint(Nightshade.warn)
            }
            .font(.system(size: 14, weight: .semibold))
        }
    }
}
