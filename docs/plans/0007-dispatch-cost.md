# Plan 0007: what a dispatch costs

Part of step 5 of plan 0006. The scheduler (`src/render/schedule_model.ts`) assumes that a trace
dispatch takes time in proportion to its pixels. It doesn't, so heavy scenes render several times
slower than they could. Status: done.

## Measured (2026-11-24, Xe3 iGPU, 952×1423 canvas, NW.js)

GPU time of dispatches at random places, two rounds in reversed order, with the graph UI kept out
of it. Path Trace with 8 bounces. "225 boxes" and "60 boxes" are on a plane.

| Pixels | 225 boxes | 225 boxes, preview | 60 boxes | room | open |
|---|---|---|---|---|---|
| 256 | 8.1 ms | | | | |
| 512 | 9.1 | | | | |
| 1,024 | 9.2 | 6.5 | 4.0 | 0.95 | 0.65 |
| 2,048 | 11.1 | 7.9 | 4.5 | 0.95 | 0.75 |
| 4,096 | 14.3 | 7.7 | 7.0 | 1.3 | 0.8 |
| 8,192 | 28 | 10.5 | 8.2 | 1.7 | 1.3 |
| 16,384 | 50 | 18.6 | 9.6 | 2.7 | 2.0 |
| 32,768 | 83 | 36 | 15.9 | 4.8 | 3.4 |
| 65,536 | | 83 | 29 | 8.9 | 6.6 |

- **A dispatch takes about as long as its pixels plus 3,000 to 10,000 more.** The fixed part is
  probably the longest path in it, and a small dispatch doesn't fill the GPU. It isn't the GPU's
  clock in heavy scenes. In light ones the clock does follow the load, so their rows mix both.
- **The tile size (16, 32 or 64) makes no difference** at equal pixel counts.
- **Consequence:** the scheduler settles where its estimate agrees with itself. At 1,024 pixels,
  9.2 ms read as 9,000 ms per megapixel, so 10 ms allow one tile. Because there is one dispatch per
  animation frame, that takes 16,000 ms of wall time per megapixel, where 4,096 pixels take 4,300.
  It depends on early timings: with 4 bounces, 2 of 3 loads settled on 64-pixel tiles and were fine.
- **Worst case too:** at 256 pixels the cost per evaluation reads as 645 ns instead of 30 to 40.
  The worst-case cap then allows a single 16-pixel tile forever.
- **What the UI notices.** Presented frames of a small animation next to dispatches of the 225-box
  scene (`PipelineReporter` events, 2.5 s each):

  | Pixels | Dispatch | Presented | Dropped |
  |---|---|---|---|
  | 0 | | 151 | 0 |
  | 1,024 | 8.5 ms | 151 | 0 |
  | 4,096 | 12.5 ms | 150 | 0 |
  | 8,192 | 21 ms | 148 | 0 |
  | 16,384 | 41 ms | 115 to 120 | 7 |
  | 32,768 | 77 ms | 76 | 39 |

  Up to 12.5 ms the latency is unchanged (17 ms). At 21 ms it's 50. Once it has risen, Chromium
  keeps it there, even with no load.
- **The stalls while orbiting are gone.** They were the graph's idle re-sync, which the path.ux
  branch fixes: 12 s of orbiting with 75 boxes, two runs each, had 11 and 32 frames over 40 ms (up
  to 384) before, and none (31 and 33 at most) after. Nothing more is planned for them.

## Changes

1. **Tiles in scattered order,** so that a dispatch holds a mixture of sky and shapes and its cost is
   steady. `pickTiles` walks a permutation: a stride coprime to the tile count, near 0.618 of it.
2. **At rest, a larger budget:** 0.75 of the frame interval, at most 12.5 ms, when no input came for
   500 ms and no view that renders has changed for 150 ms. It applies to the dispatch only. Resets,
   scales and tile sizes always get the normal budget.
3. **At rest, dispatches grow while that's efficient** (`DispatchSize`, per kernel). Sizes are 1,024
   pixels, or one tile if that's more, times a power of two. Starting from what the budget allows,
   rounded up, the size doubles as long as a dispatch stays within the rest budget, or takes
   at most 35 ms and at most 1.4 times as long as half the size. Otherwise it goes back to half, and
   tries again after 240 dispatches, or 30 if the worst case stood in the way. The budget rule wins
   if it allows more. Above 32,768 pixels only the budget counts.
   - 35 ms is per submit, so views that render at once share it.
   - A reset keeps the size but forgets what was measured for it.
4. **The worst-case cap may assume an overhead of 2,048 pixels when growing,** up to twice the size
   that was measured. A dispatch of 256 pixels no longer blocks the next size. If there is no
   overhead, that underestimates the worst case by less than 2 times, for one dispatch: under 1 s at
   the cap of 500 ms. The choice of the tile size keeps the linear bound.
5. **The worst-case cap of a dispatch is shared among the views that render,** not all visible ones.
6. **The low stage covers the canvas first,** for at most a second. It ended after 150 ms even if it
   had rendered a few tiles only, so that scattered tiles landed on black.

`msPerMpx`, `predictMs`, `pickScale`, `coveredScale` and the stats stay as they are, so the moving
preview doesn't change.

## Expected

- 225 boxes: about 4,300 ms per megapixel of wall time at 4 and at 8 bounces, in every load.
- 400 boxes, 8 bounces: far below the 65,000 or more that it can settle at now.
- 16 bounces: better than now, but the worst-case cap (a path may run 4,096 evaluations) keeps it
  below 4,096 pixels.
- 60 boxes: about 850. `room`: faster too, because of the GPU's clock.
- Dispatches of at most 35 ms while settled, and about twice that when a size is tried.

## Known costs

- Any input, such as moving the mouse, goes back to the 10 ms budget for 500 ms. In heavy scenes
  accumulation then slows down by several times. That's on purpose: it keeps the UI responsive.
- The first pass over a slow image is scattered tiles over the low stage, not a sweep.

## Tests

- `tests/render_model.test.ts`: the permutation; `DispatchSize` with a simulated cost `a + b × pixels`
  for `a` from 0 to 30 ms, with noise, with a cost that changes; the worst-case credit's bound.
- `tests/render_sim.test.ts`: the fake GPU gets a fixed cost per dispatch. Its existing checks hold
  with and without it. The rest size applies only at rest.
- In the app: 60, 225 and 400 boxes, `room` and `open`, 4, 8 and 16 bounces, two views, dispatch
  times through new pipelines and orbits, and presented frames.

## Pressure test of the first draft (2026-11-24)

A fresh agent built the draft on the side and ran it in the app and on the fake GPU. The draft had a
cost model of `c × (pixels + 2048)` everywhere, a rest budget of up to 16 ms, and at least 4,096
pixels at rest if they were predicted to take at most 25 ms.

### Survived

- Heavy dispatches have a fixed cost that isn't the GPU's clock.
- All four changes together: 4,070 to 4,320 in 7 of 7 loads of the 225-box scene, where the current
  code takes 14,800 to 16,500.
- Scattered tiles aren't optional: without them dispatches reach 46 to 90 ms, and the UI's latency is
  50 to 67 ms instead of 17 to 33.

### Broke, and how the plan changed

| Problem | Change |
|---|---|
| The worst case was underestimated up to 6 times (one tile is always allowed, so 256 pixels could become 4,096): a true worst case of 2.6 s in a simulation. 1.5 s was called safe, but 1.4 s once lost the GPU. | Credit only up to twice the measured size, and not in the choice of the tile size. |
| 16 bounces settled at 512 to 768 pixels. | The same credit. The cap itself stays. |
| 400 boxes collapsed to one 16-pixel tile: 4,096 pixels missed the 25 ms limit. With a fixed cost above the budget there is no size that meets it. | An efficiency rule instead of a predicted time. |
| On a GPU without the overhead, the preview chose too fine a scale: 21% background on 29 of 30 orbit frames. | The model isn't used for scales. |
| A reset without input took the rest budget, and a scale that the next frame couldn't cover. | The rest budget is for dispatches only. |
| 16 ms and 25 ms raise the UI's latency; slow frames raised the budget. | At most 12.5 ms. More only where it's efficient, and only without input. |
| The least size was per view. | The limit is per submit. |
| `msPerMpx` meant something else, which broke the stats and the simulation's checks. | It's unchanged. |
| Baselines of the 60-box scene and `room` were overstated. | Corrected. |

The revised plan wasn't pressure-tested again as a whole. Its tests cover the cases above.

## Results (2026-11-24)

Wall time in ms per megapixel-sample at rest, Path Trace, the graph UI kept out of it. Each range is
over several 2.5 s windows and loads, in one session. The old build ran in turn with earlier versions
of the new one. The final sizes were measured after it, and `room` and `open` only with the first
version, which is the same for them. Change 6 came last and was measured in dispatch times only.

| Scene | Before | After |
|---|---|---|
| 225 boxes, 8 bounces | 16,400 | 3,930 to 4,360 (3 of 3 loads) |
| 225 boxes, 4 bounces | 3,400 to 4,200, by luck 16,300 | 4,000 to 4,250, after up to 5 s at 6,900 |
| 225 boxes, 16 bounces | 65,000 | 20,900 to 27,200 |
| 400 boxes, 8 bounces | 68,000 to 73,000 | 21,200 to 23,600 |
| 60 boxes, 8 bounces | 1,350 to 2,800 | 680 to 850 |
| `room`, 8 bounces | 90 to 190 | 67 to 80 |
| `open`, 4 bounces | 54 to 78 | 45 to 51 |
| 225 boxes, preview | 2,600 to 4,100 | 2,040 to 2,130 |

- **Dispatches** after a new pipeline and through four orbits and zooms: at most 35 ms (59 before).
- **Presented frames:** none dropped, at rest and with the pointer moving. The latency is 17, 33 or
  50 ms with both builds; Chromium changes it by itself, so this doesn't tell them apart.
- **Two views:** both render at rest and while one orbits, also after a device loss, and go idle.
  With 225 boxes each gets about 950 pixels per frame, because they share the worst-case cap.
- `tools/smoke_samples.mjs` passes. 22 deliberate bugs all fail the tests.
- **Tried and dropped:** steps of 1.4 times and steps up to the worst-case cap. The sizes then don't
  fit whole tiles, so some were never measured, and loads differed by a factor of 2.

### Still open

- **The worst-case cap holds back** 16 bounces, 400 boxes and two heavy views. It assumes that every
  pixel runs every evaluation at a cost that includes idle threads, which real dispatches don't do
  at once. A better bound would need the kernel to report its longest path.
- **Input slows accumulation down** to the old speed for 500 ms, or to one 64-pixel tile where those
  were chosen (about 14 ms).
- **Any other GPU,** software rendering, and displays above 75 Hz are untested.
