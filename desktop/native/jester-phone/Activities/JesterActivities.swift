import ActivityKit
import SwiftUI
import WidgetKit

/*
 * His Live Activities, as iOS draws them: on the lock screen, and in the Dynamic Island (compact beside the camera,
 * minimal when another app's shares it, expanded when pressed). A widget extension of his iPhone app's, with nothing
 * of its own but this: what each one says and does is his server's (src/main/live-activities.js), how it looks the
 * Shared folder's (ActivityViews.swift), and its buttons run in the app (ActivityIntents.swift).
 *
 * And, on iOS 18 and later, his Control Center buttons (JesterControls.swift), which open the app to do their work.
 */
@main
struct JesterActivities: WidgetBundle {
    var body: some Widget {
        JesterLiveActivity()
        // A task he's working on this iPhone through the helper, started by the app itself (PhoneTaskLiveActivity.swift).
        PhoneTaskLiveActivity()
        if #available(iOS 18.0, *) {
            AskJesterControl()
            LightsControl()
        }
    }
}

struct JesterLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: JesterActivityAttributes.self) { context in
            ActivityLockScreen(id: context.attributes.id, kind: context.attributes.kind, state: context.state, stale: context.isStale)
                .activityBackgroundTint(Nightshade.ground.opacity(0.94))
                .activitySystemActionForegroundColor(Nightshade.orb)
        } dynamicIsland: { context in
            let look = ActivityLook(kind: context.attributes.kind, state: context.state, stale: context.isStale)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    OrbGlyph(color: look.edge, size: 30).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Trailing(look: look, big: true).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(context.state.title)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Nightshade.text)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    IslandBottom(id: context.attributes.id, look: look).padding(.horizontal, 4)
                }
            } compactLeading: {
                IslandLeading(look: look)
            } compactTrailing: {
                IslandTrailing(look: look)
            } minimal: {
                if look.countdown != nil || look.ringing || look.finished {
                    IslandTrailing(look: look)
                } else {
                    IslandLeading(look: look)
                }
            }
            .keylineTint(look.edge)
        }
    }
}
