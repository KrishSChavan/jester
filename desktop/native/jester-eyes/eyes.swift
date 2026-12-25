// jester-eyes: watches the screen while Jester works on it, and says when it changes and when it's come to rest (the
// user, 2026-12-24, choosing that he watches live, and only during tasks). Until now each step was followed by reading the window again and
// again to see whether anything had happened, for at most 420 ms, and what changed without changing a control (an
// order, a colour, a picture) was "nothing". Long-lived: Jester (src/main/eyes.js) writes one JSON command a line on
// stdin, and it answers one JSON line each on stdout, plus an event line whenever the screen changes or settles.
//
// How: one ScreenCaptureKit stream of the display being worked on (Jester's own windows left out of it, so his ripple
// and his pill are no change), or of one window when he works behind yours, made small (half its points across) and
// slow (5 to 10 frames a second), only between `start` and `stop`. Each frame is compared with the one before, an
// 8-pixel tile at a time. What keeps moving (a video, a spinner, a blinking caret) is learned within the stream and
// told apart from the rest (`moved`, not `changed`): a page with a video on it still comes to rest, and what changes
// inside the video is never "nothing changed". What Jester's own steps change isn't learned (`acted`): eight scrolls
// in a row were a "video" until 2026-12-24, and the ninth was nothing.
//
// What it keeps and sends: the last small frame, in memory, to compare the next with, and nothing else. Nothing is
// ever written to disk. A picture leaves it only when asked for (`crop`, `read`, `looks`), taken then at the screen's
// own size, since a frame small enough to watch with is too small to read; password and card fields' places are
// blacked out in it first, and a place that can't be understood means no picture at all. While macOS Secure Input is
// on (some app is taking a password) it stops the stream, drops the frame and refuses pictures, by itself.
//
// It needs Screen Recording, as Jester's (a child process has its parent's permission). It never asks for it: without
// it, `start` says so and nothing is captured.
//
// Commands (rects are {x,y,w,h} in global points from the main display's top left, as the driver's frames are):
//   {"id":1,"op":"start","display":1,"fps":8,"stillMs":250,"exclude":[pid,…]}   or "window":<window number>, or
//                                                  "rect":{…}: the display most of it is on
//     → {"id":1,"ok":true,"rect":{…},"fps":8}  or  {"id":1,"ok":false,"need":"permission"} | {…,"detail":"…"}
//   {"id":2,"op":"stop"}                         → {"id":2,"ok":true}
//   {"id":2,"op":"pause"} / {"id":2,"op":"resume"}   as if Secure Input were on, until told otherwise
//   {"id":2,"op":"acted","at":<ms since 1970>}   a step of his was done then: what it changes is no video
//     → {"id":2,"ok":true}                       which also says it's there, and not stuck; as `status` does
//   {"id":3,"op":"crop","rect":{…},"maxWidth":1280,"maxHeight":1568,"mask":[{…}]}
//     → {"id":3,"ok":true,"jpeg":"<base64>","width":…,"height":…,"rect":{…},"masked":n}   rect: what it shows
//   {"id":4,"op":"looks","boxes":[{"id":7,"rect":{…}}]}
//     → {"id":4,"ok":true,"looks":[{"id":7,"colour":"#rrggbb","background":"#rrggbb","contrast":4.6,"textHeight":12,"dimmed":false}]}
//   {"id":5,"op":"read","rect":{…},"mask":[{…}]}
//     → {"id":5,"ok":true,"lines":[{"text":"…","rect":{…},"confidence":0.98}],"removed":n}
// Events:
//   {"event":"changed","rects":[{…}],"share":0.03,"at":<ms since 1970>}
//   {"event":"moved","rects":[{…}],"at":<ms>}                something changed where it keeps moving: a film, or news in it
//   {"event":"still","for":250,"at":<ms>,"movers":[{…}]}     nothing changed for that long, but for what keeps moving
//   {"event":"sight","on":false,"why":"secure"|"paused"|"blank"}   it can't see for now; "on":true once it can again
//   {"event":"stopped","why":"you"|"<error>"}                the stream ended without being told to; "you": from the
//                                                            menu bar's own Stop button
//
// `--self-test` checks the parts that need no screen (what's a change, black boxes, what's taken out of read words).
import Carbon
import CoreGraphics
import CoreMedia
import Foundation
import ImageIO
import ScreenCaptureKit
import Vision

setvbuf(stdout, nil, _IOLBF, 0)

func say(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object), let line = String(data: data, encoding: .utf8) else { return }
  print(line)
  fflush(stdout)
}

func epochMs() -> Double { Date().timeIntervalSince1970 * 1000 }

// MARK: Places

func number(_ value: Any?) -> Double? {
  guard let value = value as? NSNumber, value.doubleValue.isFinite else { return nil }
  return value.doubleValue
}

func rectIn(_ value: Any?) -> CGRect? {
  guard let object = value as? [String: Any], let x = number(object["x"]), let y = number(object["y"]), let w = number(object["w"]), let h = number(object["h"]), w >= 0, h >= 0 else { return nil }
  return CGRect(x: x, y: y, width: w, height: h)
}

/** Every place to black out, or nil when any can't be understood: a picture isn't given with a password left in it. */
func masksIn(_ value: Any?) -> [CGRect]? {
  guard let list = value as? [Any] else { return nil }
  let rects = list.compactMap(rectIn)
  return rects.count == list.count ? rects : nil
}

func json(_ rect: CGRect) -> [String: Any] {
  let tenth = { (value: CGFloat) in (Double(value) * 10).rounded() / 10 }
  return ["x": tenth(rect.minX), "y": tenth(rect.minY), "w": tenth(rect.width), "h": tenth(rect.height)]
}

// MARK: What changed

/** A tile, in the small frame's pixels: about 15 points on the screen, a word's height. */
let TILE = 8
/** Two pixels this far apart (of 255, in any one colour) are different: past what a repeated draw varies by. */
let APART: Int32 = 10
/** When each tile last changed is kept in slots this long, 32 of them. */
let SLOT_MS = 250.0
/** A tile that changed in this many of the last 12 slots (3 s), spread over at least 2 s, keeps moving. A caret that
    blinks changes about 6; a page that loads in bits is done before it's been at it for so long. */
let MOVES = 5
let MOVES_WITHIN = 12
let MOVES_SPREAD = 8
/** Something that ticks each second (a clock, a song's time): this many ticks, evenly, and it's a mover too.
    Never learned, so told as `changed` every time: what changes each 1.5 to 3 s (a carousel, a slow counter), which is
    slower than a tick is taken to be; and what begins to tick while steps of his come 700 ms apart or less, which leave
    it hardly a slot of its own to be seen in. A film that one of his steps starts is learned some seconds late (over 20
    at three frames a second, with steps that close). Each is news too many, never one too few. */
let TICKS = 5
/** One that hasn't moved by itself for this long has stopped, and what it does next is news again. */
let CALM_MS = 1500.0
/** And for this long when he does something next: what's drawn bit by bit has come by then. */
let DRAWN_MS = 500.0
/** What changes in this many slots from a step of his (the step's own and two more) is that step's doing. */
let ACT_SLOTS = 3
/** From this long between one move and the next, a mover has a beat to be held to: a film's or a page's drawing goes
    quicker, and one that has just been learned is taken to. */
let TICK_MS = 440.0
/** The longest there can be between two ticks: five slots, and a frame's wait. */
let SLOWEST_MS = 1400.0
/** How far off its beat a tick can come: about a frame's wait. */
let OFF_BEAT_MS = 150.0
/** A beat is put right by each tick, the less the more there have been, up to this many; and by one that came in a slot
    of his by no more than this share, or steps at an even pace would make it theirs. */
let MOST_KEPT = 32.0
let PULL = 0.005

struct Changed {
  var tiles: [Int] = []
  /** Those that changed where something keeps moving: as like as not the film, but it can't be told. */
  var inside: [Int] = []
  /** Movers that have come to rest: how it ended up is a change, as of when it last moved. */
  var calmed: [Int] = []
  var calmedAt = 0.0
}

/** The last frame, and which of its tiles changed when. No screen in it: pixels in, tiles out. */
final class ChangeMap {
  let width: Int
  let height: Int
  let columns: Int
  let rows: Int
  private var last: [UInt8]
  private var primed = false
  /** A bit a slot, the newest the lowest. */
  private var history: [UInt32]
  private(set) var moving: [Bool]
  /**
   * When each last moved with nothing of his to have moved it. What one of his steps changes is held to the beat from
   * there (`due`), and isn't what keeps a mover one: a countdown that had stopped stayed one for as long as he worked
   * there, and what his steps did was only "moved": ten that had worked were "nothing changed" (2026-12-24).
   */
  private var aloneAt: [Double]
  /** When each last moved by itself, those that were due in one of his slots counted. */
  private var movedAt: [Double]
  /** How long it is from one of its moves to the next, in ms, and how many times it has been that. */
  private var beats: [Double]
  private var kept: [Double]
  private var slot = 0
  private var actedSlot = Int.min / 2

  init(width: Int, height: Int) {
    self.width = width
    self.height = height
    columns = (width + TILE - 1) / TILE
    rows = (height + TILE - 1) / TILE
    last = [UInt8](repeating: 0, count: width * height * 4)
    history = [UInt32](repeating: 0, count: columns * rows)
    moving = [Bool](repeating: false, count: columns * rows)
    aloneAt = [Double](repeating: 0, count: columns * rows)
    movedAt = aloneAt
    kept = aloneAt
    beats = [Double](repeating: SLOT_MS, count: columns * rows)
  }

  /** The tiles of this frame (BGRA) that differ from the last one's; none of the first. */
  func feed(_ pixels: UnsafePointer<UInt8>, bytesPerRow: Int, at: Double) -> Changed {
    var differ = [Bool](repeating: false, count: columns * rows)
    let packed = width * 4
    last.withUnsafeMutableBufferPointer { last in
      for y in 0..<height {
        let now = pixels + y * bytesPerRow
        let was = last.baseAddress! + y * packed
        if memcmp(now, was, packed) == 0 { continue }
        if primed {
          let row = (y / TILE) * columns
          for column in 0..<columns where !differ[row + column] {
            let from = column * TILE * 4
            let to = min(packed, from + TILE * 4)
            if memcmp(now + from, was + from, to - from) == 0 { continue }
            var at = from
            while at < to {
              if abs(Int32(now[at]) - Int32(was[at])) > APART || abs(Int32(now[at + 1]) - Int32(was[at + 1])) > APART || abs(Int32(now[at + 2]) - Int32(was[at + 2])) > APART {
                differ[row + column] = true
                break
              }
              at += 4
            }
          }
        }
        memcpy(was, now, packed)
      }
    }
    defer { primed = true }
    return learn(differ, at: at)
  }

  /** What the clock alone changes: movers that have come to rest while no frame came (a still screen sends none). */
  func passed(at: Double) -> Changed { learn(nil, at: at) }

  /**
   * He did something at `since` (now, or a moment ago): what it changes isn't something that moves by itself, however
   * often he does it. And a page that took its time to load, and has, isn't a film: it's let go, and told as calmed.
   * It has after half a second for what was drawn bit by bit, but not between two ticks of a clock, which half a second
   * let go of at every step, so that each second was news and he took it for his step's doing (2026-12-24).
   */
  func acted(since: Double, at: Double) -> Changed {
    turn(to: at)
    actedSlot = max(actedSlot, min(slot, Int(since / SLOT_MS)))
    // What it changed before this was known here is taken back.
    let after = UInt32(truncatingIfNeeded: (UInt64(1) << UInt64(min(31, slot - actedSlot) + 1)) - 1)
    for index in history.indices where !moving[index] && movedAt[index] >= since { (history[index], movedAt[index], aloneAt[index]) = (history[index] & ~after, 0, 0) }
    var changed = Changed()
    guard moving.contains(true) else { return changed }
    for group in groups(moving, columns: columns, rows: rows, reach: 2) where large(group) {
      guard group.tiles.allSatisfy({ movedAt[$0] < since - rest(beats[$0], least: DRAWN_MS) }) else { continue }
      for tile in group.tiles { calm(tile, &changed) }
    }
    return changed
  }

  private func calm(_ tile: Int, _ changed: inout Changed) {
    moving[tile] = false
    history[tile] = 0
    changed.calmed.append(tile)
    changed.calmedAt = max(changed.calmedAt, movedAt[tile])
  }

  /** How long one with this beat can go without a move of its own and not have stopped: a tick can come late, or be missed. */
  private func rest(_ beat: Double, least: Double) -> Double { beat < TICK_MS ? least : max(least, 2 * beat + OFF_BEAT_MS) }

  /** Whether these, moving together, are due to move at `at`: what changes them in one of his slots is theirs only then. */
  private func due(_ tiles: [Int], at: Double) -> Bool {
    let since = at - tiles.reduce(0) { max($0, movedAt[$1]) }
    let beat = tiles.reduce(Double.infinity) { min($0, beats[$1]) }
    // Still at the move it's making, or a film, whose frames come one on another.
    if since <= OFF_BEAT_MS || (beat < TICK_MS && since <= beat + OFF_BEAT_MS) { return true }
    guard beat >= TICK_MS, since <= rest(beat, least: CALM_MS) else { return false }
    // From when it last ticked alone: counted from each change that came near a tick, his own even pace would do for a beat.
    let last = tiles.max { aloneAt[$0] < aloneAt[$1] }!
    return onBeat(at - aloneAt[last], beats[last])
  }

  private func onBeat(_ since: Double, _ beat: Double) -> Bool {
    let turns = (since / beat).rounded()
    return turns > 0 && abs(since - turns * beat) <= min(beat / 4, OFF_BEAT_MS)
  }

  /** Its beat, from a move of its own at `at`. */
  private func keepTime(_ tile: Int, at: Double) {
    let since = at - movedAt[tile]
    if since <= OFF_BEAT_MS {
      // One move in more than one frame; but nothing that goes on for a second is a tick.
      if history[tile] & 0b1111 == 0b1111 { beats[tile] = SLOT_MS }
    } else if beats[tile] >= TICK_MS, onBeat(since, beats[tile]), onBeat(at - aloneAt[tile], beats[tile]) {
      putRight(tile, at: at, most: 1)
      kept[tile] = min(kept[tile] + 1, MOST_KEPT)
    } else {
      (beats[tile], kept[tile]) = (since > SLOWEST_MS ? SLOT_MS : since, 1)
    }
  }

  /** The beat brought nearer to what a move at `at` makes it, counted from the last that was surely its own. */
  private func putRight(_ tile: Int, at: Double, most: Double) {
    let since = at - aloneAt[tile], turns = max(1, (since / beats[tile]).rounded())
    let share = (since / turns / beats[tile] - 1) * turns / (turns + kept[tile])
    beats[tile] *= 1 + max(-most, min(most, share))
  }

  private func turn(to at: Double) {
    let now = Int(at / SLOT_MS)
    let by = slot == 0 ? 0 : max(0, now - slot)
    slot = max(slot, now)
    if by > 0 {
      for index in history.indices where history[index] != 0 { history[index] = by >= 32 ? 0 : history[index] << UInt32(by) }
    }
  }

  private func learn(_ differ: [Bool]?, at: Double) -> Changed {
    turn(to: at)
    let his = (0..<ACT_SLOTS).contains(Int(at / SLOT_MS) - actedSlot)
    var changed = Changed()
    for index in moving.indices where moving[index] && at - movedAt[index] > rest(beats[index], least: CALM_MS) { calm(index, &changed) }
    // Judged before this frame's own changes are learned: a tile that moves for the first time is always a change.
    guard let differ else { return changed }
    let left = leftOut(his ? at : nil)
    for index in differ.indices where differ[index] {
      if left[index] { changed.inside.append(index) } else { changed.tiles.append(index) }
      if his {
        // His step's doing, unless it was due. And what's changed in his slots never makes it a mover.
        guard moving[index] ? left[index] : due([index], at: at) else { continue }
        history[index] |= 1
        movedAt[index] = at
        if beats[index] >= TICK_MS { putRight(index, at: at, most: PULL) }
        continue
      }
      history[index] |= 1
      if !moving[index] { moving[index] = keepsMoving(history[index]) }
      keepTime(index, at: at)
      aloneAt[index] = at
      movedAt[index] = at
    }
    return changed
  }

  /**
   * The movers, and what's in the middle of one: a film's dark corner that changes now and then is the film. Only a
   * mover of some size (3 tiles each way, well filled) takes in its whole box and a tile round it; a caret is just
   * its own tiles, or the letter typed beside it would go unseen. `his`: when, in a slot of his: then only those that
   * are due to move.
   */
  private func leftOut(_ his: Double?) -> [Bool] {
    guard moving.contains(true) else { return moving }
    var left = moving
    for group in groups(moving, columns: columns, rows: rows, reach: 2) {
      if let his, !due(group.tiles, at: his) {
        for tile in group.tiles { left[tile] = false }
        continue
      }
      guard large(group) else { continue }
      let box = group.box
      for row in max(0, box.minRow - 1)...min(rows - 1, box.maxRow + 1) {
        for column in max(0, box.minColumn - 1)...min(columns - 1, box.maxColumn + 1) { left[row * columns + column] = true }
      }
    }
    return left
  }

  private func large(_ group: Group) -> Bool {
    let wide = group.box.maxColumn - group.box.minColumn + 1, tall = group.box.maxRow - group.box.minRow + 1
    return wide >= 3 && tall >= 3 && Double(group.tiles.count) >= 0.35 * Double(wide * tall)
  }

  /** These tiles as a few boxes, in the frame's pixels. */
  func boxes(_ tiles: [Int], most: Int = 12) -> [CGRect] {
    guard !tiles.isEmpty else { return [] }
    var on = [Bool](repeating: false, count: columns * rows)
    for tile in tiles { on[tile] = true }
    var found = groups(on, columns: columns, rows: rows, reach: 2).sorted { $0.tiles.count > $1.tiles.count }.map { group in
      let box = group.box
      return CGRect(x: box.minColumn * TILE, y: box.minRow * TILE, width: (box.maxColumn - box.minColumn + 1) * TILE, height: (box.maxRow - box.minRow + 1) * TILE)
    }
    // Past that many, the small ones are told as one: where they are matters less than that they are.
    if found.count > most {
      let rest = found[(most - 1)...].reduce(CGRect.null) { $0.union($1) }
      found = Array(found[..<(most - 1)]) + [rest]
    }
    let frame = CGRect(x: 0, y: 0, width: width, height: height)
    return found.map { $0.intersection(frame) }
  }
}

func keepsMoving(_ history: UInt32) -> Bool {
  let recent = history & ((1 << UInt32(MOVES_WITHIN)) - 1)
  if recent.nonzeroBitCount >= MOVES, (31 - recent.leadingZeroBitCount) - recent.trailingZeroBitCount >= MOVES_SPREAD { return true }
  // Ticks: single slots about a second apart (3 to 5 slots), as the seconds of a clock are.
  var gaps = 0
  var since: Int? = nil
  for slot in 0..<32 where history & (1 << UInt32(slot)) != 0 {
    if let before = since {
      let gap = slot - before
      if gap == 1 { since = slot; continue }
      guard (3...5).contains(gap) else { break }
      gaps += 1
    }
    since = slot
  }
  return gaps >= TICKS - 1
}

struct TileBox {
  var minColumn: Int, maxColumn: Int, minRow: Int, maxRow: Int
}

typealias Group = (box: TileBox, tiles: [Int])

/** Tiles that are on, gathered with those within `reach` of them: each group's box, and which are in it. */
func groups(_ on: [Bool], columns: Int, rows: Int, reach: Int) -> [Group] {
  var seen = [Bool](repeating: false, count: on.count)
  var found: [Group] = []
  for start in on.indices where on[start] && !seen[start] {
    var box = TileBox(minColumn: start % columns, maxColumn: start % columns, minRow: start / columns, maxRow: start / columns)
    var tiles: [Int] = []
    var next = [start]
    seen[start] = true
    while let tile = next.popLast() {
      tiles.append(tile)
      let column = tile % columns, row = tile / columns
      box.minColumn = min(box.minColumn, column); box.maxColumn = max(box.maxColumn, column)
      box.minRow = min(box.minRow, row); box.maxRow = max(box.maxRow, row)
      for r in max(0, row - reach)...min(rows - 1, row + reach) {
        for c in max(0, column - reach)...min(columns - 1, column + reach) {
          let index = r * columns + c
          if on[index], !seen[index] { seen[index] = true; next.append(index) }
        }
      }
    }
    found.append((box, tiles))
  }
  return found
}

// MARK: A picture's pixels

/** BGRA, rows packed. */
struct Picture {
  var width: Int
  var height: Int
  var pixels: [UInt8]

  init(width: Int, height: Int, pixels: [UInt8]) {
    self.width = width
    self.height = height
    self.pixels = pixels
  }

  init?(_ image: CGImage) {
    width = image.width
    height = image.height
    pixels = [UInt8](repeating: 0, count: width * height * 4)
    let (w, h) = (width, height)
    let drawn = pixels.withUnsafeMutableBytes { bytes -> Bool in
      guard let context = CGContext(data: bytes.baseAddress, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: Picture.layout) else { return false }
      context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
      return true
    }
    if !drawn { return nil }
  }

  static let layout = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue

  func image() -> CGImage? {
    guard let provider = CGDataProvider(data: Data(pixels) as CFData) else { return nil }
    return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGBitmapInfo(rawValue: Picture.layout), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
  }

  /** In memory only: ImageIO writes to a Data, never a file. */
  func jpeg(quality: Double) -> Data? {
    guard let image = image() else { return nil }
    let data = NSMutableData()
    guard let to = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(to, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(to) ? data as Data : nil
  }

  /**
   * Each place painted black, with MASK_MARGIN points round it, rounded outwards: a frame a little off still covers
   * the field. `shows`: what of the screen the picture is.
   * @returns how many of them are in it
   */
  mutating func black(out masks: [CGRect], shows: CGRect) -> Int {
    var painted = 0
    let kx = Double(width) / shows.width, ky = Double(height) / shows.height
    for mask in masks {
      let wide = mask.insetBy(dx: -MASK_MARGIN, dy: -MASK_MARGIN)
      let left = max(0, Int(((wide.minX - shows.minX) * kx).rounded(.down))), right = min(width, Int(((wide.maxX - shows.minX) * kx).rounded(.up)))
      let top = max(0, Int(((wide.minY - shows.minY) * ky).rounded(.down))), bottom = min(height, Int(((wide.maxY - shows.minY) * ky).rounded(.up)))
      guard left < right, top < bottom else { continue }
      painted += 1
      for y in top..<bottom {
        for x in left..<right {
          let at = (y * width + x) * 4
          pixels[at] = 0; pixels[at + 1] = 0; pixels[at + 2] = 0; pixels[at + 3] = 255
        }
      }
    }
    return painted
  }
}

/** As marks.js MASK_MARGIN, but in points, so it's at least that on any screen. */
let MASK_MARGIN = 4.0

// MARK: How a control looks

struct Look {
  let colour: (Int, Int, Int)
  let background: (Int, Int, Int)
  let contrast: Double
  /** How tall its words are drawn, in pixels: a line's ink, top to bottom. */
  let ink: Double
}

func luminance(_ c: (Int, Int, Int)) -> Double {
  let part = { (value: Int) -> Double in
    let v = Double(value) / 255
    return v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * part(c.0) + 0.7152 * part(c.1) + 0.0722 * part(c.2)
}

/** WCAG's: 1 for the same, 21 for black on white. */
func contrast(_ a: (Int, Int, Int), _ b: (Int, Int, Int)) -> Double {
  let (x, y) = (luminance(a), luminance(b))
  return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}

func hex(_ c: (Int, Int, Int)) -> String { String(format: "#%02x%02x%02x", c.0, c.1, c.2) }

/** A look is made up from this many pixels at most: a whole window's took a tenth of a second (2026-12-24). */
let LOOK_PIXELS = 20_000
/** Its rows are skipped only past this many: they're what the words' height is measured in. */
let LOOK_ROWS = 200

/**
 * The colour most of it is, and the one that stands out most from it (its words, or its icon). Words' edges are
 * blends of the two, so the one that's furthest off, of those there's a fair bit of, is the words' own.
 */
func look(_ picture: Picture, in box: CGRect, most: Int = LOOK_PIXELS) -> Look? {
  let area = box.intersection(CGRect(x: 0, y: 0, width: picture.width, height: picture.height)).integral
  let (left, top, right, bottom) = (Int(area.minX), Int(area.minY), min(picture.width, Int(area.maxX)), min(picture.height, Int(area.maxY)))
  guard !area.isNull, right - left >= 4, bottom - top >= 4 else { return nil }
  let down = max(1, (bottom - top + LOOK_ROWS - 1) / LOOK_ROWS)
  let ys = stride(from: top, to: bottom, by: down)
  let across = max(1, ((right - left) * ((bottom - top + down - 1) / down) + most - 1) / most)
  let xs = stride(from: left, to: right, by: across)
  var bins = [Int: (count: Int, r: Int, g: Int, b: Int)]()
  for y in ys {
    for x in xs {
      let at = (y * picture.width + x) * 4
      let (b, g, r) = (Int(picture.pixels[at]), Int(picture.pixels[at + 1]), Int(picture.pixels[at + 2]))
      let key = (r >> 4) << 8 | (g >> 4) << 4 | b >> 4
      let was = bins[key] ?? (0, 0, 0, 0)
      bins[key] = (was.count + 1, was.r + r, was.g + g, was.b + b)
    }
  }
  let mean = { (bin: (count: Int, r: Int, g: Int, b: Int)) in (bin.r / bin.count, bin.g / bin.count, bin.b / bin.count) }
  guard let most = bins.values.max(by: { $0.count < $1.count }) else { return nil }
  let background = mean(most)
  let enough = max(3, bins.values.reduce(0) { $0 + $1.count } / 250)
  let distance = { (a: (Int, Int, Int), b: (Int, Int, Int)) in abs(a.0 - b.0) + abs(a.1 - b.1) + abs(a.2 - b.2) }
  let others = bins.values.filter { $0.count >= enough }.map(mean)
  guard let colour = others.max(by: { distance($0, background) < distance($1, background) }), distance(colour, background) > 24 else {
    return Look(colour: background, background: background, contrast: 1, ink: 0)
  }
  // Lines: rows with ink in them, a gap between one line and the next.
  let far = distance(colour, background) / 2
  var runs: [Int] = []
  var run = 0
  for y in ys {
    var inked = 0
    for x in xs {
      let at = (y * picture.width + x) * 4
      if distance((Int(picture.pixels[at + 2]), Int(picture.pixels[at + 1]), Int(picture.pixels[at])), background) > far { inked += 1 }
    }
    if inked > 0 { run += down } else if run > 0 { runs.append(run); run = 0 }
  }
  if run > 0 { runs.append(run) }
  // The dot of an i, an underline: not a line of their own.
  let tallest = runs.max() ?? 0
  let lines = runs.filter { $0 * 2 >= tallest }.sorted()
  return Look(colour: colour, background: background, contrast: contrast(colour, background), ink: lines.isEmpty ? 0 : Double(lines[lines.count / 2]))
}

/** Faint on a plain background: how a control that can't be used is drawn. Words on a coloured button are its own style. */
func dimmed(_ look: Look) -> Bool {
  let (r, g, b) = look.background
  return look.ink > 0 && look.contrast < 2.5 && max(r, g, b) - min(r, g, b) < 60
}

// MARK: Words read off the screen

struct Line {
  var text: String
  var box: CGRect
  var confidence = 1.0
}

func pattern(_ text: String, _ options: NSRegularExpression.Options = [.caseInsensitive]) -> NSRegularExpression { try! NSRegularExpression(pattern: text, options: options) }

/** What a page asking for a code, or a message bringing one, says. As marks.js SECRET_FIELD and messages/classify.js
    (CODE_NOUN): the word alone is enough, but for the codes that prove nothing (a ZIP code, VS Code) and pinning a tab. */
let CODE_WORDS = pattern(#"\b(?:otp|passcodes?|tokens?|2fa|mfa|two[- ](?:factor|step)|cvv2?|cvc2?|csc)\b|\b(?:verification|security|confirmation|authentication|log[- ]?in|sign[- ]?in|access|one[- ]?time|single[- ]use) (?:code|pin|password)\b|(?<!\b(?:zip|postal|post|area|country|dial(?:l)?ing|source|vs|studio|claude|qr|bar|promo|discount|coupon|gift|dress|error|status|exit)[ -])\bcodes?\b(?!\s+(?:review|editor|block|snippet)s?\b)|\bpins?\b(?!\s+(?:to|this|it|tab|message|chat|note|conversation|board)\b)"#)
/** A code's figures: in one piece, or in twos, threes or fours. */
let FIGURES = #"(?:\d{2}[ \-–]\d{2}[ \-–]\d{2}|\d{3,4}[ \-–]\d{3,4}|\d{4,8})"#
/** What names a code, just before it. As classify.js CODE_AFTER and MIXED_AFTER. */
let CODE_NOUN = #"\b(?:codes?|pin|otp|passcode|password|token)"#
/** A card's number: 13 to 19 figures, in groups or not. */
let CARD = pattern(#"(?<!\d)(?:\d[ \-–—.·]{0,2}){12,18}\d(?!\d)"#)
/** Always taken out: a card's number (13 to 19 figures, in groups or not), a social security number, an IBAN, a
    password or a code its own line names, Google's own codes, and six figures on their own, which is what most codes are. */
let ALWAYS = [
  // Before the card's, which would take only the figures at its end.
  pattern(#"\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,7}(?: ?[A-Z0-9]{1,3})?\b"#, []),
  CARD,
  // A figure read as a letter (O for 0, l for 1, S for 5) still leaves a card's groups of four.
  pattern(#"(?<![A-Za-z0-9])(?=(?:[^\d\n]*\d){10})[0-9OoQDIlSBZ|]{4}(?:[ \-–—·]{1,2}[0-9OoQDIlSBZ|]{4}){2}[ \-–—·]{1,2}[0-9OoQDIlSBZ|]{1,7}(?![A-Za-z0-9])"#, []),
  pattern(#"(?<!\d)\d{3}[-–]\d{2}[-–]\d{4}(?!\d)"#),
  // All of the line: a password can have spaces in it, and a code can come in twos. "Password is:" and "Password -" too.
  pattern(#"(?<=\b(?:password|passcode|passphrase)(?:\s?[(\[][^()\[\]]{0,30}[)\]])?(?:\s{1,2}(?:is|was))?(?:\s?[:：=]\s{0,2}|\s{1,2}[\-–—]\s{1,2}))\S.*"#),
  // "Your temporary password is x7Kp", and a field read together with its label. Not "password is incorrect".
  pattern(#"(?<=\b(?:password|passcode)\s{1,2}(?:is\s{1,2})?)(?=\S*\d)(?=\S*[a-z])\S{4,}"#),
  pattern("(?<=\(CODE_NOUN)(?:\\s{1,2}(?:is|was))?\\s{0,2}[:\\-=–#(]?\\s{0,2})\(FIGURES)(?!\\d)"),
  pattern(#"(?<=\b(?i:code|pin|otp|passcode|password|token)\s{0,2}(?:is|:|=)\s{0,2})[A-Z0-9]{4,10}\b"#, []),
  // The same in small letters, when there's a figure among them: "code: x7Kp", not "code: other".
  pattern(#"(?<=\b(?:code|pin|otp|token)\s{0,2}(?:is|:|=)\s{0,2})(?=[a-z]*\d)[a-z0-9]{4,10}\b"#),
  pattern("(?<![\\d$€£])\(FIGURES)(?=\\s{1,3}(?:is|as)\\s{1,3}(?:your|the)\\b.*\(CODE_NOUN)\\b)"),
  pattern("(?<=\\b(?:use|enter|type|input)\\s{1,2})\(FIGURES)(?=\\s+(?:to|as|for)(?:\\s*$|\\s+(?:verify|confirm|sign[- ]?in|log[- ]?in|complete|finish|authenticate|access|reset)\\b))"),
  pattern(#"\bG-\d{4,8}\b"#),
  // Not money, nor part of a longer number, a time or a date.
  pattern(#"(?<![\d$€£+/])(?<!\d[.,:\-–( ])\d{3}[ \-–]?\d{3}(?![\d%/])(?![.,:\-–]\d)(?! \d)"#)
]
/** Taken out once the screen speaks of a code anywhere: shorter and longer ones, spaced ones, letters mixed in. */
let WITH_CODE_WORDS = [
  pattern(#"(?<!\d)(?:\d ){3,7}\d(?!\d)"#),
  pattern(#"(?<![\d$€£])(?<!\d[ \-–:./])\d{2}([ \-–])\d{2}\1\d{2}(?![ \-–:./]?\d)"#),
  pattern(#"(?<![\d$€£])\d{3,4}[ \-–]\d{3,4}(?!\d)"#),
  // A list of recovery codes: x7k2p-9qmrt.
  pattern(#"\b(?=[a-z\-]*\d)(?=[\d\-]*[a-z])[a-z0-9]{4,6}-[a-z0-9]{4,6}\b"#),
  pattern(#"(?<![\d$€£])(?<!\d[,.:/])\d{3,8}(?!\d|[,.:/]\d)"#),
  pattern(#"\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{5,10}\b"#, [])
]
/** A line that only names a password's field, whosever it is ("Master password", "Password (required)"): what's in the
    field is under it, or beside it. Not a question, nor one that says to do something with a password, or that it's
    forgotten: those are buttons, links and headings, and what's under them is worth reading. */
let PASSWORD_LABEL = pattern(#"^\W*(?!.*[?？])(?!(?:.*\W)?(?:forgot(?:ten)?|know|use|using|(?:log|sign)[ -]?in with|change|reset|show|hide|save|update|remove|create|invalid|incorrect|wrong|without|no)\b.*\bpass(?:word|code|phrase)\b)(?:(?:please|enter|confirm|repeat|re-?enter|re-?type|type|verify)\s+){0,2}(?:[\p{L}\d'’.\-]+\s+){0,3}(?:password|passcode|passphrase)(?:\s*[(\[][^()\[\]]*[)\]]|\s+for\b.{1,40})?(?:\s+(?:is|was))?\W*$"#)
/** A label read as one line with the link, button or hint beside it ("Password Forgot password?", "Password is required"),
    or one that asks ("What's your password?"): a label all the same, whatever comes after its first words. */
let PASSWORD_FIRST = pattern(#"^\W*(?:(?:please|enter|confirm|repeat|re-?enter|re-?type|type|verify|your|the|new|current|old|master|what[’']?s|what is)\s+){0,4}(?:password|passcode|passphrase)(?:\s+(?:forgot(?:ten)?|show|hide|is|must|should|needs?|at least|required|to (?:log|sign)[ -]?in)\b.*)?\W*$"#)
/** The buttons and links there are by a password's field, and the next field's name: all that's left of what's under it.
    Whatever else is there is hidden, hints and all: told apart by what hints say, each one that wasn't known was taken
    for the password, and the password under it was read out (2026-12-24). */
let BY_A_PASSWORD = pattern(#"^\W*(?:show|hide|or|forgot(?:ten)?(?: (?:my|your|the))?(?: (?:password|passcode|user ?name|email|login|it))?|(?:need|get) help(?: (?:signing|logging) in)?|(?:trouble|problems?) (?:signing|logging) in|remember (?:me|password|my (?:password|login|details|device)|this (?:device|computer|browser))(?: (?:for|on) .{1,30})?|(?:keep me|stay) (?:logged|signed) in|(?:log|sign)[ -]?(?:in|on|up)(?: (?:with|using|as|to)\b.*)?|continue(?: (?:with|as)\b.*)?|(?:use|sign in with)(?: an?| your)? (?:passkey|touch id|security key|code)(?: instead)?|(?:don[’']?t|do not) have an account(?:\W+(?:sign up|register|create (?:one|an account)))?|privacy(?: policy)?|terms(?: (?:of (?:service|use)|(?:and|&) conditions))?|(?:create|open|register|new)(?: an?| your| my| new)* account|register|next(?: step)?|back|ok|done|cancel|submit|save|connect|join|unlock|(?:show|hide|save|reset|change|update)(?: my| your)? (?:password|passcode)|(?:(?:please|enter|confirm|repeat|re-?enter|re-?type|verify|your|the|new|current|old)\s+)*(?:password|passcode|passphrase)(?: again)?|user ?name|e-?mail(?: address)?)\W*$"#)
/** How far under a label its field is looked for: about three lines, each with the space there is between two. */
let UNDER_A_LABEL = 5.0
let CARD_LABEL = pattern(#"\bcard (?:number|no\b|#)|\b(?:credit|debit) card\b"#)
let TAKEN_OUT = "•••"

func matches(_ regex: NSRegularExpression, _ text: String) -> Bool {
  regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
}

/**
 * The lines with card numbers and codes taken out, and how many were. Before anything leaves this process: a picture
 * of the same words is only given with its secret fields blacked out, and their words mustn't get round that.
 */
func redact(_ read: [Line], masks: [CGRect] = []) -> (lines: [Line], removed: Int) {
  // Words half under a black box: what shows of them could be the end of a code, misread.
  let lines = read.filter { line in !masks.contains { $0.insetBy(dx: -MASK_MARGIN, dy: -MASK_MARGIN).intersects(line.box) } }
  var removed = read.count - lines.count
  let codes = lines.contains { matches(CODE_WORDS, $0.text) }
  var kept: [Line] = []
  let split = inPieces(lines, codes: codes)
  let passwords = inFields(lines)
  for (index, line) in lines.enumerated() {
    if split.contains(index) { removed += 1; continue }
    if passwords.contains(index) {
      removed += 1
      kept.append(Line(text: TAKEN_OUT, box: line.box, confidence: line.confidence))
      continue
    }
    var text = line.text
    for regex in ALWAYS + (codes ? WITH_CODE_WORDS : []) {
      let range = NSRange(text.startIndex..., in: text)
      let count = regex.numberOfMatches(in: text, range: range)
      guard count > 0 else { continue }
      removed += count
      text = regex.stringByReplacingMatches(in: text, range: range, withTemplate: TAKEN_OUT)
    }
    var out = line
    out.text = text
    kept.append(out)
  }
  return (kept, removed)
}

/** Whether these are on one line across the screen. */
func beside(_ a: CGRect, _ b: CGRect) -> Bool { abs(a.midY - b.midY) <= max(4, max(a.height, b.height) / 2) }

/** What's in the fields that are named only by the line over them, or before them: all that's there but known buttons. */
func inFields(_ lines: [Line]) -> Set<Int> {
  var out = Set<Int>()
  for label in lines where matches(PASSWORD_LABEL, label.text) || matches(PASSWORD_FIRST, label.text) {
    let box = label.box
    for (index, line) in lines.enumerated() where !matches(BY_A_PASSWORD, line.text) {
      let after = line.box.midX > box.midX && beside(line.box, box)
      let under = line.box.midY > box.midY && !beside(line.box, box) && line.box.minY - box.maxY <= box.height * UNDER_A_LABEL && line.box.minX < box.maxX + box.height && line.box.maxX > box.minX - box.height
      if after || under { out.insert(index) }
    }
  }
  return out
}

/**
 * Secrets read a piece at a time: a card's number drawn as four groups, or as two halves; a code as one box a figure.
 * Three or more groups of four figures side by side, pieces that make a card's number together, any of a card's
 * groups where the screen says "Card number", or (when it speaks of a code) four or more single figures or three pairs.
 */
func inPieces(_ lines: [Line], codes: Bool) -> Set<Int> {
  let only = { (text: String, count: Int) -> Bool in
    let trimmed = text.trimmingCharacters(in: .whitespaces)
    return trimmed.count == count && trimmed.allSatisfy { $0.isASCII && $0.isNumber }
  }
  var out = Set<Int>()
  for (count, least) in codes ? [(4, 3), (2, 3), (1, 4)] : [(4, 3)] {
    let pieces = lines.indices.filter { only(lines[$0].text, count) }
    for piece in pieces {
      let row = pieces.filter { beside(lines[$0].box, lines[piece].box) }
      if row.count >= least { out.formUnion(row) }
    }
  }
  // Groups of at least four figures, as a card's are: not a table's row of small numbers.
  let groups = lines.indices.filter { matches(CARD_PIECE, lines[$0].text) }
  if lines.contains(where: { matches(CARD_LABEL, $0.text) }) { out.formUnion(groups) }
  for first in groups {
    let row = groups.filter { beside(lines[$0].box, lines[first].box) && lines[$0].box.minX >= lines[first].box.minX }.sorted { lines[$0].box.minX < lines[$1].box.minX }
    for count in stride(from: 2, through: row.count, by: 1) where matches(WHOLE_CARD, row[..<count].map { lines[$0].text }.joined(separator: " ")) { out.formUnion(row[..<count]) }
  }
  return out
}
let CARD_PIECE = pattern(#"^\s*\d{4,}(?:[ \-–—.·]{1,2}\d{4,})*\s*$"#)
let WHOLE_CARD = pattern(#"^\s*(?:\d[ \-–—.·]{0,3}){12,18}\d\s*$"#)

func recognise(_ image: CGImage) throws -> [(String, CGRect, Double)] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  // Labels and names aren't prose: put right by a dictionary, "Kokoro" comes back as something else.
  request.usesLanguageCorrection = false
  request.automaticallyDetectsLanguage = true
  try VNImageRequestHandler(cgImage: image).perform([request])
  return (request.results ?? []).compactMap { found in
    guard let best = found.topCandidates(1).first else { return nil }
    return (best.string, found.boundingBox, Double(best.confidence))
  }
}

// MARK: The stream

struct Failure: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}

enum Target: Equatable {
  case display(CGDirectDisplayID)
  case window(CGWindowID)
}

struct Wanted {
  var target: Target
  var fps: Double
  var stillMs: Double
  var exclude: Set<pid_t>
}

/** Where a window is now, in global points. Its place needs no permission. */
func frameOf(window: CGWindowID) -> CGRect? {
  guard let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String: Any]], let bounds = list.first?[kCGWindowBounds as String] else { return nil }
  return CGRect(dictionaryRepresentation: bounds as! CFDictionary)
}

/** The display most of `rect` is on. */
func displayHolding(_ rect: CGRect) -> CGDirectDisplayID? {
  var ids = [CGDirectDisplayID](repeating: 0, count: 16)
  var count: UInt32 = 0
  guard CGGetActiveDisplayList(16, &ids, &count) == .success else { return nil }
  let share = { (id: CGDirectDisplayID) -> CGFloat in
    let on = CGDisplayBounds(id).intersection(rect)
    return on.isNull ? 0 : on.width * on.height
  }
  return ids[..<Int(count)].filter { share($0) > 0 }.max { share($0) < share($1) }
}

/** Everything below runs on this queue: frames, commands and timers never meet. */
let work = DispatchQueue(label: "jester-eyes.work", qos: .userInitiated)
/** Reading words takes tens of milliseconds, seconds the first time: not on the queue the frames come on. */
let reading = DispatchQueue(label: "jester-eyes.read", qos: .userInitiated)
/** Nor are a screenful of controls' looks: while they were counted there, what changed meanwhile was told too late. */
let judging = DispatchQueue(label: "jester-eyes.look", qos: .userInitiated)

final class Eyes: NSObject, SCStreamOutput, SCStreamDelegate {
  private var wanted: Wanted? = nil
  private var stream: SCStream? = nil
  private var filter: SCContentFilter? = nil
  private var map: ChangeMap? = nil
  /** Where the screen is in the frame, in its pixels: ScreenCaptureKit centres what doesn't fit exactly. */
  private var content = CGRect.zero
  /** Bumped by every start and stop: what an older one had going comes back to nothing. */
  private var generation = 0
  private var lastChange = 0.0
  private var saidStill = true
  private var blind: String? = nil
  private var ticker: DispatchSourceTimer? = nil
  private var ticks = 0
  /** Told to look away (`pause`): kept through a start, so one while he's paused doesn't look. */
  private var paused = false
  /** Which start is the latest: one that's been overtaken doesn't take its successor's stream down. */
  private var starts = 0
  /** The start that hasn't been answered yet. macOS doesn't always say that one failed (its capture service gone in the
      middle, 2026-12-24: the stream was told, startCapture never), so whatever ends it answers it. */
  private var unanswered: (([String: Any]) -> Void)? = nil

  /** Why nothing may be looked at now, or nil. */
  private func hidden() -> String? { IsSecureEventInputEnabled() ? "secure" : paused ? "paused" : nil }

  /** Where what's watched is on the screen now. */
  private func place() -> CGRect? {
    switch wanted?.target {
    case .display(let id): return CGDisplayBounds(id)
    case .window(let id): return frameOf(window: id)
    case nil: return nil
    }
  }

  // MARK: Start and stop

  func start(_ next: Wanted, reply: @escaping ([String: Any]) -> Void) {
    end()
    guard CGPreflightScreenCaptureAccess() else { return reply(["ok": false, "need": "permission"]) }
    wanted = next
    starts += 1
    let mine = starts
    unanswered = reply
    tick()
    let answer = { [self] in answered(["ok": true, "rect": json(place() ?? .zero), "fps": next.fps]) }
    if let why = hidden() {
      sight(off: why)
      return answer()
    }
    begin { [self] error in
      // Overtaken by another start, or stopped: answered by that.
      guard starts == mine, wanted != nil else { return }
      // A password field came up while it was starting: it's on, and looks once that's done.
      guard let error, hidden() == nil, blind == nil else { return answer() }
      end(why: "\(error)")
    }
  }

  private func answered(_ answer: [String: Any]) {
    let reply = unanswered
    unanswered = nil
    reply?(answer)
  }

  func stop() { end() }

  func pause(_ on: Bool) {
    paused = on
    if wanted != nil { watchHidden() }
  }

  private func end(why: String = "stopped") {
    answered(["ok": false, "detail": why])
    generation += 1
    wanted = nil
    ticker?.cancel()
    ticker = nil
    blind = nil
    drop()
  }

  /** A step of his: what changes from then on is its doing (ChangeMap.acted). */
  func acted(since: Double) {
    guard let map, blind == nil else { return }
    let now = epochMs()
    told(map.acted(since: min(since, now), at: now), at: now)
  }

  /** The stream taken down and its frame let go. */
  private func drop() {
    stream?.stopCapture { _ in }
    stream = nil
    filter = nil
    map = nil
  }

  private func begin(_ done: @escaping (Error?) -> Void) {
    guard let wanted else { return done(Failure("stopped")) }
    generation += 1
    let mine = generation
    let back = { [self] (error: Error?) in work.async { if self.generation == mine { done(error) } else { done(Failure("stopped")) } } }
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { shared, error in
      work.async { [self] in
        guard generation == mine else { return done(Failure("stopped")) }
        guard let shared else { return back(error ?? Failure("the screen can’t be listed")) }
        let filter: SCContentFilter
        let size: CGSize
        switch wanted.target {
        case .display(let id):
          guard let display = shared.displays.first(where: { $0.displayID == id }) else { return back(Failure("no such display")) }
          let own = shared.applications.filter { wanted.exclude.contains($0.processID) || $0.bundleIdentifier.hasPrefix("com.jester.desktop") }
          filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
          size = CGDisplayBounds(id).size
        case .window(let id):
          guard let window = shared.windows.first(where: { $0.windowID == id }) else { return back(Failure("no such window")) }
          filter = SCContentFilter(desktopIndependentWindow: window)
          size = window.frame.size
        }
        guard size.width >= 1, size.height >= 1 else { return back(Failure("nothing to see")) }
        // Half its points across: a word's change still shows, and there's little to compare.
        let width = Int(min(max(size.width / 2, min(size.width, 800)), 1280))
        let height = max(1, Int((CGFloat(width) * size.height / size.width).rounded()))
        let config = SCStreamConfiguration()
        config.width = width
        config.height = height
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.colorSpaceName = CGColorSpace.sRGB
        config.minimumFrameInterval = CMTime(value: 1000, timescale: CMTimeScale(wanted.fps * 1000))
        // The pointer going by is no change.
        config.showsCursor = false
        config.queueDepth = 3
        config.ignoreShadowsSingleWindow = true
        let stream = SCStream(filter: filter, configuration: config, delegate: self)
        do { try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: work) } catch { return back(error) }
        self.stream = stream
        self.filter = filter
        map = nil
        lastChange = epochMs()
        saidStill = false
        stream.startCapture { error in
          work.async { [self] in
            guard generation == mine else {
              stream.stopCapture { _ in }
              return done(Failure("stopped"))
            }
            if error != nil { drop() }
            done(error)
          }
        }
      }
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    work.async { [self] in
      guard stream === self.stream else { return }
      let byUser = (error as NSError).domain == SCStreamErrorDomain && (error as NSError).code == SCStreamError.Code.userStopped.rawValue
      let starting = unanswered != nil
      end(why: error.localizedDescription)
      // One that never got going is told by its start's answer.
      if starting, !byUser { return }
      say(["event": "stopped", "why": byUser ? "you" : error.localizedDescription])
    }
  }

  /** It can't see for now, and says why; or it can again. */
  private func sight(off why: String?) {
    guard blind != why else { return }
    blind = why
    var event: [String: Any] = ["event": "sight", "on": why == nil]
    if let why { event["why"] = why }
    say(event)
  }

  // MARK: Frames

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard stream === self.stream, type == .screen,
          let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first,
          let status = (info[.status] as? Int).flatMap(SCFrameStatus.init(rawValue:)) else { return }
    if status == .blank || status == .suspended {
      map = nil
      return sight(off: "blank")
    }
    guard status == .complete, let buffer = CMSampleBufferGetImageBuffer(sample) else { return }
    sight(off: nil)
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return }
    let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
    let scale = info[.scaleFactor] as? CGFloat ?? 1
    var shown = CGRect(x: 0, y: 0, width: width, height: height)
    if let dictionary = info[.contentRect], let rect = CGRect(dictionaryRepresentation: dictionary as! CFDictionary), rect.width > 0, rect.height > 0 {
      shown = CGRect(x: rect.minX * scale, y: rect.minY * scale, width: rect.width * scale, height: rect.height * scale)
    }
    // When the screen showed it, not when it came to be looked at.
    var at = epochMs()
    if let shownAt = info[.displayTime] as? UInt64 {
      let ago = Double(clockNanos(mach_absolute_time())) - Double(clockNanos(shownAt))
      if ago > 0, ago < 2e9 { at -= ago / 1e6 }
    }
    let resized = map != nil && (abs(shown.width - content.width) > 2 || abs(shown.height - content.height) > 2)
    content = shown
    if map == nil || map!.width != width || map!.height != height || resized {
      map = ChangeMap(width: width, height: height)
      _ = map!.feed(base.assumingMemoryBound(to: UInt8.self), bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), at: at)
      // A window that changed size: all of it is new.
      if resized, let place = place() { tell([place], share: 1, at: at) }
      return
    }
    told(map!.feed(base.assumingMemoryBound(to: UInt8.self), bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), at: at), at: at)
  }

  /** The frame's pixels as a place on the screen. */
  private func onScreen(_ box: CGRect, _ place: CGRect) -> CGRect {
    guard content.width > 0, content.height > 0 else { return place }
    let kx = place.width / content.width, ky = place.height / content.height
    return CGRect(x: place.minX + (box.minX - content.minX) * kx, y: place.minY + (box.minY - content.minY) * ky, width: box.width * kx, height: box.height * ky).intersection(place)
  }

  private func told(_ changed: Changed, at: Double) {
    guard let map, let place = place() else { return }
    let all = Double(map.columns * map.rows)
    if !changed.inside.isEmpty { say(["event": "moved", "rects": map.boxes(changed.inside).map { json(onScreen($0, place)) }, "at": at.rounded()]) }
    if !changed.calmed.isEmpty {
      // As of when it last moved: that it's been still since is the point, so the wait doesn't start again.
      say(["event": "changed", "rects": map.boxes(changed.calmed).map { json(onScreen($0, place)) }, "share": rounded(Double(changed.calmed.count) / all), "at": changed.calmedAt.rounded()])
    }
    if !changed.tiles.isEmpty { tell(map.boxes(changed.tiles).map { onScreen($0, place) }, share: Double(changed.tiles.count) / all, at: at) }
  }

  private func tell(_ rects: [CGRect], share: Double, at: Double) {
    lastChange = max(lastChange, at)
    saidStill = false
    say(["event": "changed", "rects": rects.map(json), "share": rounded(share), "at": at.rounded()])
  }

  private func rounded(_ share: Double) -> Double { (share * 10000).rounded() / 10000 }

  /** What no frame says: that nothing has changed for a while, that a mover has stopped, that a password is being typed. */
  private func tick() {
    ticks = 0
    let timer = DispatchSource.makeTimerSource(queue: work)
    timer.schedule(deadline: .now() + 0.05, repeating: 0.05, leeway: .milliseconds(15))
    timer.setEventHandler { [self] in
      guard let wanted else { return }
      ticks += 1
      if ticks % 4 == 0 { watchHidden() }
      guard let map, blind == nil else { return }
      let now = epochMs()
      if ticks % 5 == 0 { told(map.passed(at: now), at: now) }
      let still = now - lastChange
      if !saidStill, still >= max(wanted.stillMs, 1000 / wanted.fps) {
        saidStill = true
        let place = place() ?? .zero
        let movers = map.boxes(map.moving.indices.filter { map.moving[$0] }).map { json(onScreen($0, place)) }
        say(["event": "still", "for": still.rounded(), "at": now.rounded(), "movers": movers])
      }
    }
    ticker = timer
    timer.resume()
  }

  /** Off the moment some app takes a password, by itself and not only when told: on again once it's done. */
  private func watchHidden() {
    if let why = hidden() {
      if stream != nil || blind == "starting" || blind == nil {
        generation += 1
        drop()
      }
      sight(off: why)
      // One that was still starting is on, and will look once this is over.
      return answered(["ok": true, "rect": json(place() ?? .zero), "fps": wanted?.fps ?? 0])
    }
    // Still not seeing until the first frame comes, which says so (sight).
    guard stream == nil, blind == "secure" || blind == "paused" else { return }
    blind = "starting"
    begin { [self] error in
      guard let error, wanted != nil, blind == "starting" else { return }
      end()
      say(["event": "stopped", "why": "\(error)"])
    }
  }

  // MARK: Pictures, when asked

  /**
   * What `rect` shows now, at the screen's own size (or `most`), through the stream's own filter: Jester's windows
   * aren't in it, and a window that's covered is whole. In memory only.
   */
  func still(_ rect: CGRect, most: CGSize? = nil, done: @escaping (Result<(Picture, CGRect, CGFloat), Error>) -> Void) {
    if let why = hidden() { return done(.failure(Failure(why))) }
    guard wanted != nil, blind == nil, let filter, let place = place() else { return done(.failure(Failure("not watching"))) }
    let shows = rect.intersection(place)
    guard !shows.isNull, shows.width >= 2, shows.height >= 2 else { return done(.failure(Failure("off the screen"))) }
    let scale = CGFloat(filter.pointPixelScale)
    var fit: CGFloat = 1
    if let most { fit = min(1, most.width / (shows.width * scale), most.height / (shows.height * scale)) }
    let config = SCStreamConfiguration()
    config.sourceRect = shows.offsetBy(dx: -place.minX, dy: -place.minY)
    config.width = max(1, Int((shows.width * scale * fit).rounded()))
    config.height = max(1, Int((shows.height * scale * fit).rounded()))
    config.colorSpaceName = CGColorSpace.sRGB
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    let mine = generation
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
      let picture = image.flatMap(Picture.init)
      work.async { [self] in
        // Stopped, or a password begun, while it was taken: it's thrown away.
        if let why = hidden() { return done(.failure(Failure(why))) }
        guard generation == mine, blind == nil else { return done(.failure(Failure("not watching"))) }
        guard let picture else { return done(.failure(error ?? Failure("no picture"))) }
        done(.success((picture, shows, CGFloat(picture.width) / shows.width)))
      }
    }
  }

  /**
   * What was made of a picture elsewhere, back on `work`: `tell` only if nothing's come between (a password begun, the
   * task over), else `refuse`. Made for the picture just given to `still`'s `done`, on whose queue this is asked.
   */
  func after(_ refuse: @escaping (String) -> Void) -> (@escaping () -> Void) -> Void {
    let mine = generation
    return { tell in
      work.async { [self] in
        if let why = hidden() { return refuse(why) }
        guard generation == mine, blind == nil else { return refuse("not watching") }
        tell()
      }
    }
  }
}

let timebase: mach_timebase_info_data_t = {
  var info = mach_timebase_info_data_t()
  mach_timebase_info(&info)
  return info
}()
func clockNanos(_ ticks: UInt64) -> UInt64 { ticks / UInt64(timebase.denom) * UInt64(timebase.numer) }

// MARK: Commands

let eyes = Eyes()

func handle(_ command: [String: Any]) {
  let id = command["id"] ?? NSNull()
  let reply = { (answer: [String: Any]) in say(answer.merging(["id": id]) { mine, _ in mine }) }
  let refuse = { (why: String) in reply(["ok": false, "detail": why]) }
  let wrong = { (error: Error) in refuse((error as? Failure)?.description ?? error.localizedDescription) }
  switch command["op"] as? String {
  case "status":
    // Asked after each step that seems to have changed nothing, so nothing slow is said with it: whether macOS lets him
    // see the screen took 9 ms, with the frames kept waiting (2026-12-24).
    reply(["ok": true])
  case "start":
    var target: Target? = nil
    if let window = number(command["window"]), window > 0, window < 4_294_967_296 { target = .window(CGWindowID(window)) }
    else if let display = number(command["display"]), display > 0, display < 4_294_967_296 { target = .display(CGDirectDisplayID(display)) }
    else if let rect = rectIn(command["rect"]) { target = displayHolding(rect).map { .display($0) } }
    guard let target else { return refuse("nothing to watch") }
    let exclude = Set((command["exclude"] as? [NSNumber] ?? []).map { pid_t(truncating: $0) })
    eyes.start(Wanted(target: target, fps: min(10, max(1, number(command["fps"]) ?? 8)), stillMs: min(5000, max(100, number(command["stillMs"]) ?? 250)), exclude: exclude), reply: reply)
  case "stop":
    eyes.stop()
    reply(["ok": true])
  case "pause", "resume":
    eyes.pause(command["op"] as? String == "pause")
    reply(["ok": true])
  case "acted":
    eyes.acted(since: number(command["at"]) ?? epochMs())
    if command["id"] != nil { reply(["ok": true]) }
  case "crop":
    guard let rect = rectIn(command["rect"]) else { return refuse("no place to picture") }
    guard let masks = masksIn(command["mask"]) else { return refuse("a place to black out couldn’t be understood") }
    let most = CGSize(width: max(16, number(command["maxWidth"]) ?? 1280), height: max(16, number(command["maxHeight"]) ?? 1568))
    eyes.still(rect, most: most) { result in
      switch result {
      case .failure(let error): wrong(error)
      case .success((var picture, let shows, _)):
        let masked = picture.black(out: masks, shows: shows)
        guard let jpeg = picture.jpeg(quality: min(1, max(0.3, number(command["quality"]) ?? 0.8))) else { return refuse("no picture") }
        reply(["ok": true, "jpeg": jpeg.base64EncodedString(), "width": picture.width, "height": picture.height, "rect": json(shows), "masked": masked])
      }
    }
  case "looks":
    let boxes = (command["boxes"] as? [[String: Any]] ?? []).prefix(120).compactMap { box in rectIn(box["rect"]).map { (box["id"] ?? NSNull(), $0) } }
    let all = boxes.reduce(CGRect.null) { $0.union($1.1) }
    guard !all.isNull else { return reply(["ok": true, "looks": [Any]()]) }
    eyes.still(all) { result in
      switch result {
      case .failure(let error): wrong(error)
      case .success((let picture, let shows, let scale)):
        let answer = eyes.after(refuse)
        judging.async {
          let looks = boxes.compactMap { box -> [String: Any]? in
            let (id, rect) = box
            // In from its edges: a button's outline and round corners aren't its colours.
            let inner = rect.insetBy(dx: min(3, rect.width / 8), dy: min(3, rect.height / 8))
            guard shows.contains(CGPoint(x: rect.midX, y: rect.midY)) else { return nil }
            guard let seen = look(picture, in: CGRect(x: (inner.minX - shows.minX) * scale, y: (inner.minY - shows.minY) * scale, width: inner.width * scale, height: inner.height * scale)) else { return nil }
            return ["id": id, "colour": hex(seen.colour), "background": hex(seen.background), "contrast": (seen.contrast * 10).rounded() / 10, "textHeight": (seen.ink / Double(scale) * 10).rounded() / 10, "dimmed": dimmed(seen)]
          }
          answer { reply(["ok": true, "looks": looks]) }
        }
      }
    }
  case "read":
    guard let rect = rectIn(command["rect"]) else { return refuse("no place to read") }
    guard let masks = masksIn(command["mask"]) else { return refuse("a place to black out couldn’t be understood") }
    eyes.still(rect) { result in
      switch result {
      case .failure(let error): wrong(error)
      case .success((var picture, let shows, _)):
        _ = picture.black(out: masks, shows: shows)
        guard let image = picture.image() else { return refuse("no picture") }
        let done = eyes.after(refuse)
        reading.async {
          do {
            let found = try recognise(image).map { text, box, confidence in
              // Vision counts from the bottom left, as a share of the picture.
              Line(text: String(text.prefix(300)), box: CGRect(x: shows.minX + box.minX * shows.width, y: shows.minY + (1 - box.maxY) * shows.height, width: box.width * shows.width, height: box.height * shows.height), confidence: confidence)
            }
            let (lines, removed) = redact(found, masks: masks)
            let answer: [[String: Any]] = lines.prefix(400).map { ["text": $0.text, "rect": json($0.box), "confidence": ($0.confidence * 100).rounded() / 100] }
            done { reply(["ok": true, "lines": answer, "removed": removed]) }
          } catch { wrong(error) }
        }
      }
    }
  default:
    refuse("unknown op \(command["op"] as? String ?? "")")
  }
}

// MARK: Its own test: no screen, no permission

func selfTest() -> Bool {
  var failed = 0
  func check(_ name: String, _ ok: Bool, _ got: @autoclosure () -> Any = "") {
    if !ok { failed += 1 }
    print("\(ok ? "ok" : "not ok") - \(name)\(ok ? "" : " (\(got()))")")
  }
  /** A screen of one colour, with boxes of others on it. */
  func screen(_ boxes: [(CGRect, UInt8)], width: Int = 320, height: Int = 160) -> [UInt8] {
    var pixels = [UInt8](repeating: 255, count: width * height * 4)
    for (box, grey) in boxes {
      for y in Int(box.minY)..<Int(box.maxY) { for x in Int(box.minX)..<Int(box.maxX) { for part in 0..<3 { pixels[(y * width + x) * 4 + part] = grey } } }
    }
    return pixels
  }
  func fed(_ map: ChangeMap, _ boxes: [(CGRect, UInt8)], _ at: Double) -> Changed { map.feed(screen(boxes), bytesPerRow: 320 * 4, at: 1_000_000 + at) }
  let box = CGRect(x: 40, y: 40, width: 24, height: 16)

  // What's a change.
  var map = ChangeMap(width: 320, height: 160)
  check("the first frame is no change", fed(map, [], 0).tiles.isEmpty)
  check("the same again is no change", fed(map, [], 200).tiles.isEmpty)
  let first = fed(map, [(box, 0)], 400)
  check("a box that appears is a change, where it is", map.boxes(first.tiles) == [box], map.boxes(first.tiles))
  check("then it's still", fed(map, [(box, 0)], 600).tiles.isEmpty)
  check("a shade's difference is no change", fed(map, [(box, 6)], 800).tiles.isEmpty)
  check("a thin caret's worth is", !fed(map, [(box, 6), (CGRect(x: 200, y: 80, width: 1, height: 8), 120)], 1000).tiles.isEmpty)
  let two = fed(map, [(CGRect(x: 0, y: 0, width: 8, height: 8), 0), (CGRect(x: 300, y: 150, width: 8, height: 8), 0)], 1200)
  check("two places are two boxes, and what went is one more", map.boxes(two.tiles).count == 4, map.boxes(two.tiles))
  check("no more boxes than asked, all of it covered", map.boxes(two.tiles, most: 2).count == 2)

  // What keeps moving.
  map = ChangeMap(width: 320, height: 160)
  let film = CGRect(x: 160, y: 40, width: 80, height: 64)
  var news = 0
  var at = 0.0
  for frame in 0..<40 {
    at = Double(frame) * 125
    let seen = fed(map, [(film, UInt8(frame % 2 * 100))], at)
    if at > 2500, !seen.tiles.isEmpty { news += 1 }
  }
  check("a film is learned within 2.5 s, and is no news after", news == 0, news)
  let inside = fed(map, [(film, 100), (CGRect(x: 192, y: 64, width: 8, height: 8), 200)], at + 125)
  check("nor is what's in the middle of it, which is told as moving, never as nothing", inside.tiles.isEmpty && !inside.inside.isEmpty)
  let beside = fed(map, [(film, 0), (box, 0)], at + 250)
  check("a box beside the film is news", map.boxes(beside.tiles) == [box], map.boxes(beside.tiles))
  var calmed = Changed()
  for step in 1...12 where calmed.calmed.isEmpty { calmed = map.passed(at: 1_000_000 + at + 250 + Double(step) * 250) }
  check("the film stopping is told, as of when it stopped", !calmed.calmed.isEmpty && abs(calmed.calmedAt - (1_000_000 + at + 250)) <= 300, calmed.calmedAt)
  check("and it moving again is news", !fed(map, [(film, 60), (box, 0)], at + 4000).tiles.isEmpty)

  map = ChangeMap(width: 320, height: 160)
  let caret = CGRect(x: 100, y: 80, width: 1, height: 10)
  news = 0
  for blink in 0..<16 { if !fed(map, blink % 2 == 0 ? [] : [(caret, UInt8(0))], Double(blink) * 530).tiles.isEmpty, blink > 6 { news += 1 } }
  check("a blinking caret is learned", news == 0, news)
  check("the letter typed beside it is still news", !fed(map, [(CGRect(x: 108, y: 80, width: 6, height: 8), 0)], 16 * 530).tiles.isEmpty)

  map = ChangeMap(width: 320, height: 160)
  news = 0
  for second in 0..<14 { if !fed(map, [(box, UInt8(second % 2 * 90))], Double(second) * 1000 + 40).tiles.isEmpty, second > 8 { news += 1 } }
  check("a clock's seconds are learned", news == 0, news)

  // Ticks while he works: a stopwatch as big as a film, a step every now and then that has nothing to do with it.
  for (name, beat, gap) in [("a second", 1000.0, 900.0), ("a second", 1000, 1500), ("600 ms", 600, 900), ("600 ms", 600, 1500), ("600 ms, once it's drawn in", 600, 700), ("half a second", 500, 1100)] {
    map = ChangeMap(width: 320, height: 160)
    _ = fed(map, [], 0)
    news = 0
    let drawn = name.hasSuffix("in") ? 375.0 : 0
    for time in stride(from: 125, through: drawn, by: 125) { _ = fed(map, [(film, UInt8(time / 3))], time) }
    var (ticks, tick, step) = (0, drawn + beat, 5500.0)
    for time in stride(from: drawn + 25, through: 26_000, by: 25) {
      if time >= step {
        if !map.acted(since: 1_000_000 + time, at: 1_000_000 + time).calmed.isEmpty, time > 8000 { news += 1 }
        step += gap
      }
      if time >= tick {
        ticks += 1
        tick += beat
        if !fed(map, [(film, UInt8(ticks % 2 * 120))], time).tiles.isEmpty, time > 8000 { news += 1 }
      } else if Int(time) % 250 == 0 { _ = map.passed(at: 1_000_000 + time) }
    }
    check("what ticks every \(name) is no news once learned, nor let go of, with a step of his every \(Int(gap)) ms", news == 0, news)
  }
  map = ChangeMap(width: 320, height: 160)
  for second in 0..<10 { _ = fed(map, [(film, UInt8(second % 2 * 90))], Double(second) * 1000) }
  for step in 1...7 { _ = map.passed(at: 1_009_000 + Double(step) * 250) }
  let ticked = fed(map, [(film, 0), (box, 0)], 11_000)
  check("a clock that misses a tick is still known at its next, which is told as moving; what's beside it is news", map.boxes(ticked.tiles) == [box] && map.boxes(ticked.inside) == [film] && map.moving.contains(true), map.boxes(ticked.tiles))
  _ = map.passed(at: 1_013_000)
  check("one that has stopped for longer is news when it moves", !fed(map, [(film, 90), (box, 0)], 15_000).tiles.isEmpty)

  map = ChangeMap(width: 320, height: 160)
  var told = 0
  for step in 0..<6 { if !fed(map, [(box, UInt8(step * 40))], Double(step) * 1700).tiles.isEmpty { told += 1 } }
  check("a place his steps change now and then never is", told == 5, told)
  map = ChangeMap(width: 320, height: 160)
  told = 0
  for step in 0..<8 { if !fed(map, [(box, UInt8(step * 30))], Double(step) * 200).tiles.isEmpty { told += 1 } }
  check("nor a page that loads in bits for a second and a half", told == 7, told)

  // What he does himself, over and over, is no film.
  let pane = CGRect(x: 80, y: 0, width: 240, height: 160)
  for (name, gap, late) in [("before each", 400.0, 0.0), ("a moment after each", 400, 90), ("at 1.2 s", 1200, 90), ("quicker than they're waited on", 250, 0)] {
    map = ChangeMap(width: 320, height: 160)
    _ = fed(map, [], 0)
    told = 0
    for step in 1...12 {
      let then = Double(step) * gap
      if late == 0 { _ = map.acted(since: 1_000_000 + then, at: 1_000_000 + then) }
      if !fed(map, [(pane, UInt8(step * 20))], then + 30).tiles.isEmpty { told += 1 }
      if late > 0 { _ = map.acted(since: 1_000_000 + then, at: 1_000_000 + then + late) }
      _ = map.passed(at: 1_000_000 + then + 200)
    }
    check("twelve scrolls in a row are each a change (told of them \(name))", told == 12, told)
  }
  map = ChangeMap(width: 320, height: 160)
  _ = fed(map, [], 0)
  told = 0
  for step in 1...12 {
    let seen = fed(map, [(pane, UInt8(step * 20))], Double(step) * 400)
    if !seen.tiles.isEmpty || !seen.inside.isEmpty { told += 1 }
  }
  check("not told of his steps, a change is still never nothing", told == 12, told)

  /** A pane that takes 2.5 s to draw itself in, from 125 ms on. */
  func loaded() -> ChangeMap {
    let map = ChangeMap(width: 320, height: 160)
    _ = fed(map, [], 0)
    for step in 1...20 { _ = fed(map, [(pane, UInt8(step * 12))], Double(step) * 125) }
    return map
  }
  map = loaded()
  check("(it's taken for a film by then)", map.moving.contains(true))
  let loadedOne = map.acted(since: 1_003_200, at: 1_003_200)
  check("a page that has loaded is let go at his next step, as of when it was done", !loadedOne.calmed.isEmpty && loadedOne.calmedAt == 1_002_500, loadedOne.calmedAt)
  check("and what the step puts in its place is a change", !fed(map, [(pane, 90)], 3230).tiles.isEmpty)
  map = loaded()
  told = 0
  for step in 1...12 {
    let then = 2500 + Double(min(step, 7)) * 480 + Double(max(0, step - 7)) * 700
    _ = map.acted(since: 1_000_000 + then, at: 1_000_000 + then)
    if !fed(map, [(pane, UInt8(step % 2 * 100))], then + 30).tiles.isEmpty { told += 1 }
  }
  check("one he scrolls before it's known to have loaded is let go once he's slower: his pace is no beat of its", told >= 5, told)
  map = loaded()
  let swapped = fed(map, [(pane, 90)], 3230)
  check("without being told of the step, it's not nothing either", !swapped.tiles.isEmpty || !swapped.inside.isEmpty)

  map = ChangeMap(width: 320, height: 160)
  news = 0
  for frame in 0..<64 {
    at = Double(frame) * 125
    if frame >= 20, frame % 4 == 0 { _ = map.acted(since: 1_000_000 + at, at: 1_000_000 + at) }
    if !fed(map, [(film, UInt8(frame % 2 * 100))], at).tiles.isEmpty, at > 3000 { news += 1 }
  }
  check("a film is learned, and stays learned, while he does one step after another", news == 0, news)

  // What ticked and has stopped, changed by his steps since: a countdown before a board, a page that came in even bits.
  func stopped(_ ticks: Int, beat: Double, gap: Double, scrolls: Bool = false) -> [Bool] {
    let map = ChangeMap(width: 320, height: 160)
    var now = 0.0, shade = 0
    let to = { (time: Double) in
      while now + 250 < time { now += 250; _ = map.passed(at: 1_000_000 + now) }
      now = time
    }
    let change = { () -> Changed in shade += 1; return fed(map, [(film, UInt8(shade % 7 * 35))], now) }
    _ = change()
    for tick in 1...max(1, ticks) { to(Double(tick) * beat); _ = change() }
    return (0..<10).map { step in
      let then = Double(ticks) * beat + 1200 + Double(step) * gap
      to(then)
      _ = map.acted(since: 1_000_000 + then, at: 1_000_000 + then)
      to(then + 60)
      var seen = !change().tiles.isEmpty
      // What it does goes on for a while: all of that is its own as well.
      if scrolls { for _ in 0..<3 { to(now + 125); seen = !change().tiles.isEmpty && seen } }
      return seen
    }
  }
  for ticks in [3, 4, 5, 8] {
    for gap in [700.0, 1300, 1700, 2400] {
      let seen = stopped(ticks, beat: 1000, gap: gap).filter { $0 }.count
      check("ten steps, each \(Int(gap)) ms, that change a place that ticked \(ticks) times and stopped are nearly all told as changes", seen >= 8, seen)
    }
  }
  let scrolled = stopped(8, beat: 1000, gap: 1300, scrolls: true).filter { $0 }.count
  check("and so is all of what each does, when it takes a while", scrolled >= 8, scrolled)
  let even = stopped(8, beat: 1000, gap: 900).filter { $0 }.count
  check("steps that come evenly, at a pace a little off what it ticked at, aren't taken for it", even >= 7, even)

  // Black boxes.
  let shows = CGRect(x: 100, y: 200, width: 160, height: 80)
  var picture = Picture(width: 320, height: 160, pixels: screen([]))
  check("a place in the picture is painted, one off it isn't", picture.black(out: [CGRect(x: 120, y: 220, width: 40, height: 10), CGRect(x: 900, y: 20, width: 40, height: 10)], shows: shows) == 1)
  let pixel = { (x: Double, y: Double) in picture.pixels[(Int((y - 200) * 2) * 320 + Int((x - 100) * 2)) * 4] }
  check("all of it, and a margin", pixel(120, 220) == 0 && pixel(159.5, 229.5) == 0 && pixel(116.5, 216.5) == 0 && pixel(163.5, 233.5) == 0)
  check("and no more", pixel(115, 220) == 255 && pixel(140, 235) == 255)
  check("places are read as given", masksIn([["x": 1, "y": 2, "w": 3, "h": 4]]) == [CGRect(x: 1, y: 2, width: 3, height: 4)] && masksIn([Any]()) == [])
  check("one that can't be understood means no picture", masksIn([["x": 1, "y": 2, "w": 3]]) == nil && masksIn(nil) == nil && masksIn([["x": 1, "y": 2, "w": "3", "h": 4]]) == nil && masksIn([NSNull()]) == nil)
  let jpeg = picture.jpeg(quality: 0.8)
  check("a JPEG is made in memory", jpeg?.prefix(2) == Data([0xff, 0xd8]))

  // How it looks: "ink" 20 pixels tall, made of bars, on a background.
  func label(ink: UInt8, on paper: UInt8) -> Picture {
    var bars = [(CGRect(x: 0, y: 0, width: 320, height: 160), paper)]
    for bar in 0..<12 { bars.append((CGRect(x: 40 + bar * 8, y: 60, width: 3, height: 20), ink)) }
    return Picture(width: 320, height: 160, pixels: screen(bars))
  }
  let plain = look(label(ink: 0, on: 255), in: CGRect(x: 20, y: 40, width: 140, height: 60))!
  check("black on white", hex(plain.colour) == "#000000" && hex(plain.background) == "#ffffff" && abs(plain.contrast - 21) < 0.1 && plain.ink == 20 && !dimmed(plain), plain)
  let faint = look(label(ink: 190, on: 250), in: CGRect(x: 20, y: 40, width: 140, height: 60))!
  check("grey on near white is dimmed", dimmed(faint) && faint.contrast < 2, faint)
  let blank = look(label(ink: 0, on: 255), in: CGRect(x: 200, y: 100, width: 60, height: 40))!
  check("nothing written is no words, not dimmed", blank.ink == 0 && blank.contrast == 1 && !dimmed(blank))
  check("too small to say", look(label(ink: 0, on: 255), in: CGRect(x: 0, y: 0, width: 2, height: 2)) == nil)

  // A window's worth of pixels, judged by a sample of them.
  var paper = [(CGRect(x: 0, y: 0, width: 2000, height: 1200), UInt8(255))]
  for row in 0..<20 { for bar in 0..<150 { paper.append((CGRect(x: 40 + bar * 12, y: 40 + row * 56, width: 4, height: 24), 0)) } }
  let big = Picture(width: 2000, height: 1200, pixels: screen(paper, width: 2000, height: 1200))
  let sampled = look(big, in: CGRect(x: 0, y: 0, width: 2000, height: 1200))!
  check("a big box looks as it does, near enough", hex(sampled.colour) == "#000000" && hex(sampled.background) == "#ffffff" && abs(sampled.ink - 24) <= 6, sampled)
  let from = epochMs()
  for _ in 0..<120 { _ = look(big, in: CGRect(x: 0, y: 0, width: 2000, height: 1200)) }
  let took = epochMs() - from
  check("and 120 of them are judged well inside the time an answer has", took < 1000, took)

  // What's taken out of words read.
  func words(_ texts: [String]) -> [String] { redact(texts.enumerated().map { Line(text: $1, box: CGRect(x: 0, y: Double($0) * 30, width: 200, height: 16)) }).lines.map(\.text) }
  for card in ["4242 4242 4242 4242", "4242424242424242", "3782-822463-10005", "Card 5555 5555 5555 4444 exp", "4242 4242 4242 424O", "42 42 42 42 42 42 42 42"] {
    let left = words([card])[0]
    check("a card's number goes: \(card)", left.contains(TAKEN_OUT) && left.filter(\.isNumber).count < 4, left)
  }
  check("the words round it stay", words(["Card 5555 5555 5555 4444 exp"]) == ["Card ••• exp"], words(["Card 5555 5555 5555 4444 exp"]))
  for code in ["482913", "Your code is 482913.", "482 913", "482-913", "G-482913 is your Google verification code"] {
    let left = words([code])[0]
    check("a code goes: \(code)", left.filter(\.isNumber).isEmpty, left)
  }
  check("a short one goes once the screen speaks of a code", words(["Enter the verification code", "4821", "Resend in 30"]) == ["Enter the verification code", "•••", "Resend in 30"], words(["Enter the verification code", "4821", "Resend in 30"]))
  check("and letters and figures, and spaced figures", words(["Your passcode", "X7K2PQ", "4 8 2 9"]) == ["Your passcode", "•••", "•••"], words(["Your passcode", "X7K2PQ", "4 8 2 9"]))
  check("SSN, IBAN and a password", words(["123-45-6789", "GB29 NWBK 6016 1331 9268 19", "Password: hunter2"]) == ["•••", "•••", "Password: •••"], words(["123-45-6789", "GB29 NWBK 6016 1331 9268 19", "Password: hunter2"]))
  for code in ["Code:482913", "(482913)", "#482913", "482913,", "Code: 482913", "Code: 4821", "PIN 4821", "Temporary PIN 4821", "Uber code 1234", "Your Uber code: 1234", "1234 is your Uber code", "Use 4821 to log in to X", "Use 4821 to", "Your token is 82731933", "Your code is 48-29-13", "Do not share this code: 4821", "Security code 123"] {
    let left = words([code])[0]
    check("a code its own line names goes: \(code)", left.contains(TAKEN_OUT) && left.filter(\.isNumber).isEmpty, left)
  }
  check("letters alone, right after the word", words(["Your code is XKQPLM"]) == ["Your code is •••"], words(["Your code is XKQPLM"]))
  check("a list of recovery codes", words(["Recovery codes", "8372 1938", "x7k2p-9qmrt"]) == ["Recovery codes", "•••", "•••"], words(["Recovery codes", "8372 1938", "x7k2p-9qmrt"]))
  check("a password under its label, or read with it", words(["Password", "hunter2", "Forgot password?"]) == ["Password", "•••", "Forgot password?"] && words(["Password hunter2"]) == ["Password •••"], words(["Password", "hunter2", "Forgot password?"]))
  check("what stands under it otherwise stays", words(["Password", "Sign in"]) == ["Password", "Sign in"] && words(["Your password is incorrect"]) == ["Your password is incorrect"])
  // Whosever password it is, and whatever it looks like (2026-12-24: each of these was still there).
  for (label, secret) in [("Master password", "hunter2"), ("App password", "abcd efgh ijkl mnop"), ("Default password", "hunter2"), ("Password (required)", "hunter2"), ("Password *", "hunter2"), ("Krish’s Wi-Fi password", "correct horse"), ("Your app password for your device", "abcd efgh ijkl mnop"), ("Please re-enter your new password:", "correct horse battery")] {
    check("what's under “\(label)” goes", words([label, secret]) == [label, TAKEN_OUT], words([label, secret]))
  }
  for (line, left) in [("Password: correct horse battery", "Password: •••"), ("Passcode: 12 34 56", "Passcode: •••"), ("Password (Wi-Fi): correct horse", "Password (Wi-Fi): •••"), ("Your code: x7Kp", "Your code: •••"), ("Your code is abc123", "Your code is •••")] {
    check("all of it goes: \(line)", words([line]) == [left], words([line]))
  }
  for (line, left) in [("Password is: hunter two", "Password is: •••"), ("Password - hunter2", "Password - •••"), ("Your new password is: Correct Horse", "Your new password is: •••")] {
    check("and all of it here: \(line)", words([line]) == [left], words([line]))
  }
  for label in ["Password Forgot password?", "Password Forgot your password?", "What’s your password?", "Password Show", "Password must be at least 8 characters", "Password is required", "Enter your password to log in"] {
    check("a label read with what's beside it is one: “\(label)”", words([label, "hunter2"]).last == TAKEN_OUT, words([label, "hunter2"]))
  }
  // A hint between the label and the password, whatever it says: only what's known to be a button is left.
  for between in ["Must be at least 8 characters", "8+ characters", "Password is required", "1 uppercase letter", "Weak", "Correct horse"] {
    check("a password goes past “\(between)”", words(["Password", between, "hunter2"]) == ["Password", TAKEN_OUT, TAKEN_OUT], words(["Password", between, "hunter2"]))
  }
  check("and past a hint and a button", words(["New password", "At least 8 characters", "Show", "hunter2"]) == ["New password", TAKEN_OUT, "Show", TAKEN_OUT], words(["New password", "At least 8 characters", "Show", "hunter2"]))
  check("further down is another matter", words(["Password", "hunter2", "Sign in", "Or", "News"]) == ["Password", TAKEN_OUT, "Sign in", "Or", "News"], words(["Password", "hunter2", "Sign in", "Or", "News"]))
  check("a passphrase that begins as a button does goes", words(["Password", "remember my dog 1975"]) == ["Password", TAKEN_OUT] && words(["Password", "forgot the milk"]) == ["Password", TAKEN_OUT])
  for next in ["Remember me", "Remember me for 30 days", "Create account", "Create an account", "Sign in with Google", "Forgotten your password?", "Next step", "Confirm password", "Email address", "Continue with Apple", "Keep me signed in", "Show password", "Or", "Use a passkey instead", "Don't have an account? Sign up", "Trouble signing in?", "Privacy Policy"] {
    check("under an empty one, “\(next)” stays", words(["Password", next]) == ["Password", next], words(["Password", next]))
  }
  for heading in ["Forgot password?", "Change password", "Reset your password", "Incorrect password", "I forgot my password", "Log in with password", "Sign in with password", "Don't know your password?", "Use your password"] {
    check("“\(heading)” names no field", words([heading, "Two-factor authentication"]) == [heading, "Two-factor authentication"], words([heading, "Two-factor authentication"]))
  }
  check("“use” after the word is no verb of it", words(["Password for the account you use", "hunter2"]) == ["Password for the account you use", TAKEN_OUT])
  check("a word after “code:” that's only a word stays", words(["Dress code: smart"]) == ["Dress code: smart"], words(["Dress code: smart"]))
  let columns = [Line(text: "User name", box: CGRect(x: 0, y: 0, width: 80, height: 16)), Line(text: "Password", box: CGRect(x: 200, y: 0, width: 80, height: 16)), Line(text: "krish", box: CGRect(x: 0, y: 30, width: 50, height: 16)), Line(text: "correct horse", box: CGRect(x: 200, y: 30, width: 90, height: 16))]
  check("the one under it, not the one read next", redact(columns).lines.map(\.text) == ["User name", "Password", "krish", "•••"], redact(columns).lines.map(\.text))
  let halves = ["4242 4242", "4242 4242"].enumerated().map { Line(text: $1, box: CGRect(x: Double($0) * 120, y: 10, width: 100, height: 16)) }
  check("a card's number in two halves goes", redact(halves).lines.isEmpty, redact(halves).lines.map(\.text))
  check("and one on two lines, under its label", words(["Card number", "4242 4242", "4242 4242"]) == ["Card number"], words(["Card number", "4242 4242", "4242 4242"]))
  let table = ["100", "250", "310", "475", "520"].enumerated().map { Line(text: $1, box: CGRect(x: Double($0) * 60, y: 10, width: 40, height: 16)) }
  check("a table's row stays", redact(table).lines.count == 5)
  let elsewhere = ["Visual Studio Code", "ZIP code 94", "Pin to top", "Room 4821", "2026"]
  check("a code that proves nothing takes nothing with it", words(elsewhere) == elsewhere, words(elsewhere))
  let ordinary = ["Inbox (1,204)", "24 Dec 2026", "15:43", "$1,250.00", "Room 4821", "2026", "+1 555 123 4567", "1 2 3 4 5 6 7", "iPhone 17 Pro", "Chapter 12", "macOS 26.6.2", "$482913"]
  check("ordinary words and numbers stay", words(ordinary) == ordinary, words(ordinary))
  let row = ["4242", "4242", "4242", "4242"].enumerated().map { Line(text: $1, box: CGRect(x: Double($0) * 60, y: 10, width: 40, height: 16)) }
  check("a card's number in four pieces goes", redact(row).lines.isEmpty)
  let column = ["2023", "2024", "2025", "2026"].enumerated().map { Line(text: $1, box: CGRect(x: 0, y: Double($0) * 30, width: 40, height: 16)) }
  check("four years down a list stay", redact(column).lines.count == 4)
  let boxes = [Line(text: "Enter your code", box: CGRect(x: 0, y: 0, width: 200, height: 16))] + "482913".enumerated().map { Line(text: String($1), box: CGRect(x: Double($0) * 40, y: 60, width: 10, height: 16)) }
  let half = [Line(text: "4oz913", box: CGRect(x: 50, y: 45, width: 60, height: 16)), Line(text: "Total", box: CGRect(x: 50, y: 80, width: 60, height: 16))]
  check("words half under a black box go", redact(half, masks: [CGRect(x: 40, y: 20, width: 200, height: 30)]).lines.map(\.text) == ["Total"])
  check("a count stays, on a screen that speaks of a code", words(["Enter the code we sent", "1,204 items at 15:43"]) == ["Enter the code we sent", "1,204 items at 15:43"], words(["Enter the code we sent", "1,204 items at 15:43"]))
  check("a code in a box a figure goes", redact(boxes).lines.map(\.text) == ["Enter your code"])

  print(failed == 0 ? "all passed" : "\(failed) failed")
  return failed == 0
}

// MARK: Running

if CommandLine.arguments.contains("--self-test") { exit(selfTest() ? 0 : 1) }

// stdin closed (Jester quit or crashed): the stream goes, and this ends.
DispatchQueue.global().async {
  while let line = readLine() {
    guard let data = line.data(using: .utf8), let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
    work.async { handle(command) }
  }
  work.async {
    eyes.stop()
    exit(0)
  }
}
signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: work)
term.setEventHandler {
  eyes.stop()
  exit(0)
}
term.resume()
dispatchMain()
