import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopTelemetryCommitDesktopUpdate,
  DesktopTelemetryRequestDesktopUpdate,
  DesktopUpdateStatusReport,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRemoteUpdates from "./DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const request = (
  requestId: string,
  extra: Partial<DesktopTelemetryRequestDesktopUpdate> = {},
): DesktopTelemetryRequestDesktopUpdate => ({
  version: 1,
  type: "requestDesktopUpdate",
  requestId,
  ...extra,
});

function runRemoteUpdatesTest(
  harness: ReturnType<typeof makeHarness>,
  body: (context: {
    readonly terminalReports: Queue.Queue<DesktopUpdateStatusReport>;
    readonly requests: Queue.Queue<DesktopTelemetryRequestDesktopUpdate>;
    readonly commits: Queue.Queue<DesktopTelemetryCommitDesktopUpdate>;
  }) => Effect.Effect<void, never, DesktopUpdates.DesktopUpdates | DesktopState.DesktopState>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<DesktopTelemetryRequestDesktopUpdate>();
      const commits = yield* Queue.unbounded<DesktopTelemetryCommitDesktopUpdate>();
      const terminalReports = yield* Queue.unbounded<DesktopUpdateStatusReport>();
      const publisher = DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
        latest: Effect.succeedNone,
        changes: Stream.empty,
        encoded: Stream.empty,
        handleControlForSource: () => Effect.void,
        removeControlSource: () => Effect.void,
        publishUpdateReport: (report) =>
          report.outcome === undefined ? Effect.void : Queue.offer(terminalReports, report),
        updateRequests: Stream.fromQueue(requests),
        updateCommits: Stream.fromQueue(commits),
        updateCancellations: Stream.empty,
      });

      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* DesktopRemoteUpdates.listen.pipe(
        Effect.provideService(DesktopTelemetryPublisher.DesktopTelemetryPublisher, publisher),
      );
      yield* body({ terminalReports, requests, commits });
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
}

describe("DesktopRemoteUpdates (auto updates disabled)", () => {
  it.effect("fails remote update requests immediately without contacting the updater", () => {
    const harness = makeHarness();

    return runRemoteUpdatesTest(harness, ({ terminalReports, requests }) =>
      Effect.gen(function* () {
        yield* Queue.offer(requests, request("req-1"));
        const report = yield* Queue.take(terminalReports);

        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.deepEqual(
          [report.requestId, report.outcome, report.reason],
          ["req-1", "failed", "Automatic updates are disabled in this build."],
        );
      }),
    );
  });

  it.effect("rejects remote track switches and install commits when disabled", () => {
    const harness = makeHarness();

    return runRemoteUpdatesTest(harness, ({ terminalReports, requests, commits }) =>
      Effect.gen(function* () {
        yield* Queue.offer(requests, request("req-switch", { channel: "nightly" }));
        const switchReport = yield* Queue.take(terminalReports);

        yield* Queue.offer(commits, {
          version: 1,
          type: "commitDesktopUpdate",
          requestId: "req-switch",
        });
        const commitReport = yield* Queue.take(terminalReports);

        assert.equal(harness.checkCount(), 0);
        assert.equal(harness.downloadCount(), 0);
        assert.equal(harness.quitAndInstalls(), 0);
        assert.equal(switchReport.outcome, "failed");
        assert.equal(switchReport.reason, "Automatic updates are disabled in this build.");
        assert.equal(commitReport.outcome, "failed");
      }),
    );
  });
});
