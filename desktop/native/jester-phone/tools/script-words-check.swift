/*
 * The phone's script words (Phone/Offline/ScriptWords.swift) checked without an iPhone, against what the real JS
 * says: tools/script-words-vectors.mjs runs script-words.js, script-manifest.js, scripts.js, numberFrom and
 * timed-words.js over the user's two manifests (read, never written) and made-up ones, and writes every answer down;
 * this checks the Swift gives the same. Each answer is written out as JSON.stringify would write it, and the two
 * compared as text: byte for byte, keys in order.
 *
 *   cd desktop/native/jester-phone
 *   node tools/script-words-vectors.mjs > build/script-words-vectors.json
 *   swiftc -O -parse-as-library Phone/Offline/ScriptWords.swift tools/script-words-check.swift -o build/script-words-check
 *   build/script-words-check build/script-words-vectors.json
 *
 * Exit 0 with every vector of every group matched; else the first few mismatches of each group, and exit 1 (2 when
 * the vectors can't be read). A group this doesn't know is a failure too: nothing written down goes unchecked.
 */
import Foundation

private var passed: [String: Int] = [:]
private var failed: [String: Int] = [:]
private var shown: [String] = []
/** Mismatches shown for each group: the first few say what's wrong; the counts say how much. */
private let mostShown = 4

private func check(_ group: String, _ what: @autoclosure () -> String, _ got: JSAny, _ want: JSAny) {
    let mine = JSONText.stringify(got)
    let theirs = JSONText.stringify(want)
    if mine == theirs {
        passed[group, default: 0] += 1
        return
    }
    failed[group, default: 0] += 1
    if failed[group, default: 0] <= mostShown { shown.append("[\(group)] \(what())\n    got:  \(mine)\n    want: \(theirs)") }
}

private func object(_ pairs: [(JSString, JSAny)]) -> JSAny { .object(JSObject(pairs)) }
private func list(_ items: [JSString]) -> JSAny { .array(items.map { .string($0) }) }
private func shown(_ value: JSAny) -> String { JSONText.stringify(value).string }

/** The vectors' num(): NaN, the infinities and -0, kept as JSON can't hold them. */
private func num(_ value: JSAny) -> JSAny {
    guard case .number(let n) = value else { return value }
    if n.isNaN { return object([("nan", .bool(true))]) }
    if n.isInfinite { return object([("inf", .number(n < 0 ? -1 : 1))]) }
    if n == 0, n.sign == .minus { return object([("negzero", .bool(true))]) }
    return value
}

private func unNum(_ value: JSAny) -> JSAny {
    guard case .object(let o) = value, o.keys.count == 1 else { return value }
    if case .bool(true)? = o["nan"] { return .number(.nan) }
    if let inf = o["inf"]?.number { return .number(inf < 0 ? -.infinity : .infinity) }
    if case .bool(true)? = o["negzero"] { return .number(-0.0) }
    return value
}

/** The vectors' opt(): undefined, kept apart from null. */
private func unOpt(_ value: JSAny) -> JSAny {
    if case .object(let o) = value, o.keys.count == 1, case .bool(true)? = o["undefined"] { return .undefined }
    return value
}

private func json(_ outcome: ScriptWords.Outcome) -> JSAny { object([("ok", .bool(outcome.ok)), ("text", .string(outcome.text))]) }

private func json(_ choice: ScriptManifest.Choice?) -> JSAny {
    guard let choice else { return .null }
    var o = JSObject([("label", .string(choice.label)), ("value", .string(choice.value))])
    if let color = choice.color { o.set("color", .string(color)) }
    return .object(o)
}

private func json(_ choice: ScriptManifest.AimChoice?) -> JSAny {
    guard let choice else { return .null }
    return object([("label", .string(choice.label)), ("value", .string(choice.value)), ("said", .string(choice.said)), ("chip", .bool(choice.chip)), ("words", list(choice.words))])
}

private func json(_ match: ScriptWords.Match?) -> JSAny {
    guard let match else { return .null }
    var o = JSObject([("script", .string(match.script)), ("control", .string(match.control))])
    if let value = match.value { o.set("value", value) }
    if let aim = match.aim { o.set("aim", .string(aim)) }
    o.set("words", .number(Double(match.words)))
    return .object(o)
}

private func json(_ text: ScriptWords.TextValue) -> JSAny {
    switch text {
    case .ok(let value): return object([("ok", .bool(true)), ("value", .string(value))])
    case .failed(let why): return object([("ok", .bool(false)), ("why", .string(why))])
    }
}

private func outcomes(_ value: JSAny) -> [ScriptWords.Outcome] {
    (value.items ?? []).map { ScriptWords.Outcome(ok: $0["ok"].truthy, text: $0["text"].text ?? "") }
}

private func result(_ value: JSAny) -> ScriptWords.RunResult {
    ScriptWords.RunResult(code: value["code"].number ?? .nan, out: value["out"].text ?? "", err: value["err"].text ?? "")
}

/** A set's blocks and scenes, as the vectors' generator had them. */
private struct Blocks {
    let blocks: [(id: JSString, manifest: ScriptManifest)]
    let view: ScriptsView

    func manifest(_ id: JSAny) -> ScriptManifest? { blocks.first { JS.same(.string($0.id), id) }?.manifest }
}

@main
struct ScriptWordsCheck {
    static func main() {
        guard CommandLine.arguments.count > 1, let data = FileManager.default.contents(atPath: CommandLine.arguments[1]),
              let vectors = JSONText.parse(JSString(String(decoding: data, as: UTF8.self))), case .object(let groups) = vectors else {
            print("script-words-check: give it the vectors' JSON (node tools/script-words-vectors.mjs > vectors.json)")
            exit(2)
        }

        var sets: [JSString: Blocks] = [:]
        if case .object(let given) = vectors["sets"] {
            for (name, set) in given.entries {
                var blocks: [(id: JSString, manifest: ScriptManifest)] = []
                for block in set["blocks"].items ?? [] {
                    guard let id = block["id"].text, let manifest = ScriptManifest(block["manifest"]) else {
                        check("sets", "\(name) block \(shown(block["id"])) didn't read as a manifest", .bool(false), .bool(true))
                        continue
                    }
                    blocks.append((id, manifest))
                }
                sets[name] = Blocks(blocks: blocks, view: ScriptsView(blocks: blocks, scenes: set["scenes"].items ?? []))
            }
        }
        func set(_ v: JSAny) -> Blocks { sets[v["set"].text ?? ""] ?? Blocks(blocks: [], view: ScriptsView(blocks: [], scenes: [])) }

        var order: [String] = []
        for (key, value) in groups.entries where key != "sets" {
            let group = key.string
            order.append(group)
            guard let items = value.items else {
                check(group, "isn't a list of vectors", .bool(false), .bool(true))
                continue
            }
            for v in items {
                switch group {
                case "plain":
                    let said = v["said"].text ?? ""
                    check(group, said.string, list(ScriptWords.plainWords(said)), v["words"])

                case "number":
                    let text = v["text"].text ?? ""
                    check(group, text.string, ScriptWords.numberFrom(text).map { .number($0) } ?? .null, v["n"])

                case "timed":
                    let said = v["said"].text ?? ""
                    check(group, said.string, .bool(ScriptWords.timedWords(said)), v["timed"])

                case "greeting":
                    let name = v["name"].text ?? ""
                    check(group, name.string, .string(ScriptWords.greetingOf(name)), v["greeting"])

                case "scene":
                    let said = v["said"].text ?? "", name = v["name"].text ?? ""
                    check(group, "\(said) / scene \(name)", .bool(ScriptWords.sceneAsked(said, name)), v["asked"])

                case "match":
                    let here = set(v)
                    let said = v["said"].text ?? ""
                    let steps: JSAny = here.view.match(said).map { object([("steps", .array([$0.step]))]) } ?? .null
                    check(group, "\(v["set"].text?.string ?? "?"): \(said)", object([("words", json(ScriptWords.matchWords(said, here.blocks))), ("steps", steps)]),
                          object([("words", v["words"]), ("steps", v["steps"])]))

                case "asks":
                    let here = set(v)
                    let steps = v["steps"].items ?? []
                    check(group, "\(v["set"].text?.string ?? "?"): \(shown(v["steps"]))", object([("asksFirst", .bool(here.view.asksFirst(steps))), ("label", .string(here.view.label(steps)))]),
                          object([("asksFirst", v["asksFirst"]), ("label", v["label"])]))

                case "step":
                    let what = "\(v["block"].text?.string ?? "?") \(shown(v["step"]))"
                    guard let manifest = set(v).manifest(v["block"]) else {
                        check(group, "\(what): no such block", .bool(false), .bool(true))
                        continue
                    }
                    var got: [(JSString, JSAny)]
                    switch ScriptWords.stepArgs(manifest, v["step"]) {
                    case .ok(let built):
                        let shape = object([("ok", .bool(true)), ("args", list(built.args)), ("control", .string(built.control.id)), ("value", num(built.value)),
                                            ("name", .string(built.name)), ("aim", built.aim.map { .string($0.value) } ?? .null)])
                        got = [("built", shape), ("done", .string(ScriptWords.doneLine(manifest, built))), ("said", .string(ScriptWords.aimSaid(manifest, built.aim)))]
                    case .failed(let why):
                        got = [("built", object([("ok", .bool(false)), ("why", .string(why))])), ("done", .null), ("said", .null)]
                    }
                    check(group, what, object(got), object([("built", v["built"]), ("done", v["done"]), ("said", v["said"])]))

                case "outcome":
                    let what = "\(v["block"].text?.string ?? "?") \(shown(v["step"])) after \(shown(v["result"]))"
                    guard let manifest = set(v).manifest(v["block"]), case .ok(let built) = ScriptWords.stepArgs(manifest, v["step"]) else {
                        check(group, "\(what): the step didn't build", .bool(false), .bool(true))
                        continue
                    }
                    check(group, what, json(ScriptWords.outcomeOf(manifest, built, result(v["result"]))), v["outcome"])

                case "failure":
                    let given = v["manifest"]
                    let line = ScriptWords.failureLine(name: given["name"].text ?? "", run: given["run"].text ?? "", result(v["result"]))
                    check(group, "\(shown(given)) after \(shown(v["result"]))", .string(line), v["line"])

                case "state":
                    let source = v["source"]
                    let state = ScriptWords.stateIn(source)
                    if case .object(let o) = v, o["aim"] != nil {
                        let aim = v["aim"]
                        let part = ScriptWords.stateFor(state, value: aim.isObject ? aim["value"].text : nil, label: aim["label"].text ?? "")
                        check(group, "\(shown(source)) for \(shown(aim))", part, v["part"])
                    } else {
                        check(group, shown(source), state, v["state"])
                    }

                case "lines":
                    let lines = ScriptWords.resultLines(v["out"].text ?? "").map { object([("mark", .string($0.mark)), ("name", .string($0.name)), ("text", .string($0.text))]) }
                    check(group, shown(v["out"]), .array(lines), v["lines"])

                case "all":
                    check(group, shown(v["outcomes"]), json(ScriptWords.allOutcome(outcomes(v["outcomes"]))), v["all"])

                case "sceneOut":
                    let name = v["scene"]["name"].text ?? ""
                    check(group, "\(name): \(shown(v["outcomes"]))", json(ScriptWords.sceneOutcome(name, outcomes(v["outcomes"]))), v["out"])

                case "slider":
                    guard let control = ScriptManifest.Control(v["control"]) else {
                        check(group, "\(shown(v["control"]["id"])): the control didn't read", .bool(false), .bool(true))
                        continue
                    }
                    let value = unOpt(v["value"])
                    check(group, "\(control.id) ← \(shown(v["value"]))", num(.number(ScriptWords.sliderValue(control, value))), v["n"])

                case "choice":
                    guard let control = ScriptManifest.Control(v["control"]) else {
                        check(group, "\(shown(v["control"]["id"])): the control didn't read", .bool(false), .bool(true))
                        continue
                    }
                    check(group, "\(control.id) ← \(shown(v["value"]))", json(ScriptWords.choiceOf(control, unOpt(v["value"]))), v["choice"])

                case "aim":
                    guard let manifest = ScriptManifest(v["manifest"]) else {
                        check(group, "\(shown(v["manifest"]["name"])): the manifest didn't read", .bool(false), .bool(true))
                        continue
                    }
                    check(group, "\(manifest.name) ← \(shown(v["value"]))", json(ScriptWords.aimChoice(manifest, unOpt(v["value"]))), v["choice"])

                case "text":
                    guard let control = ScriptManifest.Control(v["control"]) else {
                        check(group, "\(shown(v["control"]["id"])): the control didn't read", .bool(false), .bool(true))
                        continue
                    }
                    check(group, "\(control.id) ← \(shown(v["value"]))", json(ScriptWords.textValue(control, unOpt(v["value"]))), v["text"])

                case "jsString":
                    let n = unNum(v["n"])
                    check(group, shown(v["n"]), .string(JS.string(n)), v["s"])

                case "jsNumber":
                    let s = v["s"].text ?? ""
                    check(group, shown(v["s"]), num(.number(JS.number(s))), v["n"])

                default:
                    check(group, "no check here for this group", .bool(false), .bool(true))
                }
            }
        }

        let total = passed.values.reduce(0, +)
        let counts = order.map { "\($0) \(passed[$0, default: 0])" }.joined(separator: ", ")
        if failed.isEmpty {
            print("script-words-check: all \(total) vectors match the JS (\(counts))")
            exit(0)
        }
        for line in shown { print("FAIL " + line) }
        let wrong = order.filter { failed[$0] != nil } + (failed["sets"] != nil ? ["sets"] : [])
        print("script-words-check: \(failed.values.reduce(0, +)) failed (\(wrong.map { "\($0) \(failed[$0, default: 0])" }.joined(separator: ", "))), \(total) passed (\(counts))")
        exit(1)
    }
}
