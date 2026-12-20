import Foundation

/*
 * `within`: some work's answer, or nil once its time's up. A race, not a task group: a group waits for every child
 * before it returns, so work that doesn't stop when cancelled (awaiting another Task's value, an alert's answer) held the
 * caller past its time (the review, 2026-12-20: the helper's pairing alert held a `screen` well past his server's wait).
 * Here the caller has its answer when the time's up; the work is cancelled, and anything that doesn't stop for that
 * finishes on its own, unwaited.
 */

/** `work`'s answer, or nil once `seconds` have passed (`work` is then cancelled, and not waited for). */
func within<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T) async throws -> T? {
    try await race(seconds, work)
}

/** The same, for work that can't fail. */
func within<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async -> T) async -> T? {
    try? await race(seconds, work)
}

private func race<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T) async throws -> T? {
    let first = First<T?>()
    return try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { (answer: CheckedContinuation<T?, Error>) in
            first.wait(answer)
            let worker = Task {
                do {
                    first.settle(.success(try await work()))
                } catch {
                    first.settle(.failure(error))
                }
            }
            let timer = Task {
                try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000))
                first.settle(.success(nil))
            }
            first.whenSettled {
                worker.cancel()
                timer.cancel()
            }
        }
    } onCancel: {
        first.settle(.failure(CancellationError()))
    }
}

/** Whichever settles first: given to the one waiting, once. */
private final class First<T: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var waiting: CheckedContinuation<T, Error>?
    private var result: Result<T, Error>?
    private var afterwards: [@Sendable () -> Void] = []

    func wait(_ continuation: CheckedContinuation<T, Error>) {
        let settled: Result<T, Error>? = lock.withLock {
            if result == nil { waiting = continuation }
            return result
        }
        if let settled { continuation.resume(with: settled) }
    }

    func settle(_ outcome: Result<T, Error>) {
        let (continuation, then): (CheckedContinuation<T, Error>?, [@Sendable () -> Void]) = lock.withLock {
            guard result == nil else { return (nil, []) }
            result = outcome
            defer {
                waiting = nil
                afterwards = []
            }
            return (waiting, afterwards)
        }
        continuation?.resume(with: outcome)
        for step in then { step() }
    }

    func whenSettled(_ step: @escaping @Sendable () -> Void) {
        let now: Bool = lock.withLock {
            if result != nil { return true }
            afterwards.append(step)
            return false
        }
        if now { step() }
    }
}
