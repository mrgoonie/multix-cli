import { describe, expect, it } from "vitest";
import { metaModelsForTask } from "../../../../src/commands/agent/meta-model-discovery.js";
import { estimateMetaCost } from "../../../../src/providers/meta/cost.js";
import { metaCommandFor, metaModelTasks } from "../../../../src/providers/meta/models.js";
import { parseSamLine, parseSamOutput } from "../../../../src/providers/meta/sam-output.js";
import { findNodeOnlyUses, formatNodeOnlyUses } from "../../../helpers/import-graph.js";

describe("SAM output parser", () => {
  it("parses frames, sparse object ids, boxes and confidence", () => {
    const line =
      "<0f>0<|box;x1=353;y1=382;x2=453;y2=427;w=537;h=561|><|mask;x=0;y=0;data=46,101,~a;b=c|>,2<|box;x1=444;y1=625;x2=679;y2=850;w=1800;h=1200;c=0.96|><|mask;x=0;y=0;c=0.96;data=226,236,!xyz|>";
    const f = parseSamLine(line);
    expect(f.frame).toBe(0);
    expect(f.objects.map((o) => o.id)).toEqual([0, 2]);
    expect(f.objects[0]?.box).toEqual({ x1: 353, y1: 382, x2: 453, y2: 427, w: 537, h: 561 });
    expect(f.objects[0]?.mask).toEqual({
      height: 46,
      width: 101,
      encoding: "lossless",
      data: "46,101,~a;b=c",
    });
    expect(f.objects[1]?.confidence).toBe(0.96);
    expect(f.objects[1]?.mask.encoding).toBe("one_bit");
  });

  it("keeps a mask payload that contains |> not followed by a record", () => {
    const f = parseSamLine(
      "<3f>1<|box;x1=0;y1=0;x2=1;y2=1;w=2;h=2|><|mask;x=0;y=0;data=1,1,~a|>b|>",
    );
    expect(f.objects[0]?.mask.data).toBe("1,1,~a|>b");
  });

  it("returns no frames for empty output and rejects broken lines", () => {
    expect(parseSamOutput("\n")).toEqual([]);
    expect(() => parseSamLine("0<|box;|>")).toThrow(/frame marker/);
  });
});

describe("Meta cost", () => {
  const at = new Date("2026-12-17T00:00:00Z");
  it("prices images per image as a proven ceiling", () => {
    const e = estimateMetaCost({
      command: "meta image",
      model: "muse-image-2.0",
      options: { count: "3" },
      at,
    });
    expect(e).toMatchObject({ status: "estimated", high_usd: 0.03, upper_bound: "proven" });
  });

  it("prices video per second, with input video raising only the high end", () => {
    expect(
      estimateMetaCost({ command: "meta video", model: "muse-video-2.0", options: {}, at }),
    ).toMatchObject({
      high_usd: 0.8,
      upper_bound: "proven",
    });
    expect(
      estimateMetaCost({
        command: "meta video",
        model: "muse-video-2.0",
        options: { duration: "5", refVideo: ["a.mp4"] },
        at,
      }),
    ).toMatchObject({ low_usd: 0.4, high_usd: 2.8, upper_bound: "estimated" });
    expect(
      estimateMetaCost({
        command: "meta video",
        model: "muse-video-2.0",
        options: { duration: "3" },
        at,
      }).status,
    ).toBe("unknown");
  });

  it("prices transcription by whole seconds and image segmentation per image", () => {
    expect(
      estimateMetaCost({
        command: "meta transcribe",
        model: "muse-voice-transcribe-1.0",
        options: {},
        audioSeconds: 3600.9,
        at,
      }),
    ).toMatchObject({ high_usd: 0.18, upper_bound: "proven" });
    expect(
      estimateMetaCost({ command: "meta transcribe", model: "m", options: {}, at }).status,
    ).toBe("unknown");
    expect(
      estimateMetaCost({
        command: "meta segment",
        model: "sam-3.1",
        options: { image: "a.png" },
        at,
      }),
    ).toMatchObject({
      high_usd: 0.0025,
    });
    expect(
      estimateMetaCost({
        command: "meta segment",
        model: "sam-3.1",
        options: { video: "a.mp4" },
        at,
      }).status,
    ).toBe("unknown");
  });
});

describe("Meta model families and discovery", () => {
  it("maps model ids to tasks and commands by family", () => {
    expect(metaModelTasks("muse-image-3.0")).toEqual(["image", "image-edit"]);
    expect(metaModelTasks("muse-spark-1.3")).toBeUndefined();
    expect(metaCommandFor("muse-video-2.5", "image-to-video")).toBe("meta video");
    expect(metaCommandFor("sam-3.1", "analysis")).toBe("meta segment");
    expect(metaCommandFor("muse-image-2.0", "video")).toBeUndefined();
  });

  it("lists only the families that serve a task, with release dates", () => {
    const rows = metaModelsForTask(
      [
        { id: "muse-image-2.0", created: 1765843200 },
        { id: "muse-wonder-1.0", created: 1765843200 },
        { id: "muse-voice-transcribe-1.0" },
      ],
      "image",
    );
    expect(rows).toEqual([
      {
        provider: "meta",
        model: "muse-image-2.0",
        task: "image",
        released_at: "2025-12-16T00:00:00.000Z",
        released_source: "provider_listing",
      },
    ]);
  });
});

describe("Meta runtime-neutral modules", () => {
  it.each(["client.ts", "models.ts", "types.ts", "cost.ts", "sam-output.ts"])(
    "%s reaches no Node built-ins, dotenv or process through its imports",
    (file) => {
      expect(formatNodeOnlyUses(findNodeOnlyUses(`src/providers/meta/${file}`))).toEqual([]);
    },
  );
});
