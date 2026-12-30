import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type CreatorPostSample,
  analyzeOutlierShapes,
  assertNoVerbatimCopy,
  computeMedianViews,
} from "../core/outlier-shape-analyzer.js";

function makeBaselinePosts(count: number, views = 1000): CreatorPostSample[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `base-${idx}`,
    views: views + idx * 10,
    text: `Routine status update number ${idx} sharing ordinary weekly notes with our followers.`,
  }));
}

describe("outlier-shape-analyzer", () => {
  it("computes median views accurately for odd and even arrays", () => {
    assert.equal(computeMedianViews([]), 0);
    assert.equal(computeMedianViews(makeBaselinePosts(3, 100)), 110);
    assert.equal(computeMedianViews(makeBaselinePosts(4, 100)), 115);
  });

  it("filters >= 5x median outliers, ranks top 20, and enforces zero-copy shape output", () => {
    const baseline = makeBaselinePosts(30, 1000); // median = 1145
    const outliers: CreatorPostSample[] = Array.from({ length: 24 }, (_, idx) => ({
      id: `out-${idx}`,
      views: 6000 + idx * 500,
      durationSeconds: idx % 2 === 0 ? 35 : 70,
      text: `Stop wasting hours doing manual competitor audits every single week without structure.\nStep 1: capture 20 outlier teardowns and label every claim clearly.\nStep 2: extract reusable hook shape, however never copy verbatim scripts from creators.\nFinal unique confidential sentence marker number ${idx} should never appear in output.`,
      comments: [
        "How do you install this?",
        "How do you install this?",
        "Can this work without login?",
        "Can this work without login?",
        "Nice post!",
      ],
    }));

    const allPosts = [...baseline, ...outliers];
    const report = analyzeOutlierShapes(allPosts);

    assert.equal(report.minMultiplier, 5);
    assert.equal(report.outlierCount, 20, "must cap ranked outliers at top 20");
    assert.equal(report.copyGuard, "shape_only_no_verbatim_text");
    assert.ok(report.outliers[0]!.views > report.outliers[19]!.views);
    assert.ok(report.outliers[0]!.multipleOfMedian >= 5);
    assert.equal(report.outliers[0]!.first3sHookType, "contrarian_claim");
    assert.equal(report.outliers[0]!.structureShape, "list_steps");
    assert.equal(report.outliers[0]!.turnMarker, "reversal_but");
    assert.ok(report.outliers[0]!.repeatQuestionsFromComments.includes("how do you install this?"));
    assert.ok(report.sharedPatterns.topRepeatedQuestions.length >= 1);

    const copyCheck = assertNoVerbatimCopy(report, allPosts);
    assert.deepEqual(copyCheck, { ok: true });
    assert.ok(!JSON.stringify(report).includes("Final unique confidential sentence marker"));
  });

  it("supports custom multiplier and handles empty input cleanly", () => {
    const empty = analyzeOutlierShapes([]);
    assert.equal(empty.outlierCount, 0);
    assert.equal(empty.medianViews, 0);
    assert.equal(empty.sharedPatterns.dominantHookType, null);

    const posts: CreatorPostSample[] = [
      { id: "a", views: 100, text: "Normal post one" },
      { id: "b", views: 100, text: "Normal post two" },
      { id: "c", views: 100, text: "Normal post three" },
      { id: "d", views: 350, text: "Why did 25 sites score 0/25 on UCP? Save $1,200/yr with this workflow." },
    ];
    assert.equal(analyzeOutlierShapes(posts).outlierCount, 0);
    const custom = analyzeOutlierShapes(posts, { minMultiplier: 3 });
    assert.equal(custom.outlierCount, 1);
    assert.equal(custom.outliers[0]!.first3sHookType, "question_gap");
    assert.equal(custom.outliers[0]!.promisePattern, "revenue_or_cost");
  });
});
