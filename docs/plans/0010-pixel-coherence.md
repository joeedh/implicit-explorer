# Blue noise pixel correlation

Not pressure tested, at the user's request.

## Goal
- Path tracer noise that is blue across the image, so the denoiser does better and the grain looks less clumpy.
- Use Blue turns it on, and Blue Method picks one of two published methods. Hierarchical is the default.
- An earlier version had a Coherence slider that merged pixels' seeds. It was removed: Rotation implies full coherence, and Hierarchical does not need it.

## Rotation (Georgiev and Fajardo, "Blue-noise dithered sampling", SIGGRAPH 2016)
- Every pixel gets the same seed, so they all draw the same points.
- Each point is rotated (Cranley-Patterson, mod 1) by the pixel's rank in a tileable 64 x 64 void and cluster blue noise tile (`blue_noise.ts`), in two dimensions: from the tile at the pixel, and at the pixel shifted by (32, 17).
- Each use adds its own hash of a use counter (the same for every pixel), so the dimensions stay independent.
- Each pixel still converges: a fixed rotation of a low-discrepancy sequence is one. Only the correlation of the error between pixels changes.
- With few samples the shared points show as a pattern.
- Origin: the 2019 Blender patch D4993 (T65412), which used the same idea with a Coherence option.

## Hierarchical (Ahmed and Wonka 2020, as Vegdahl describes it)
- Each pixel's Morton code (a tile of up to 1024 pixels a side, each tile shuffled on its own) goes through a base 4 Owen scramble: every digit is permuted by one of the 24 permutations, picked by a hash of the digits above it.
- A pixel owns a block of `2^log2spp` consecutive points of one sequence, starting at its scrambled code times `2^log2spp`. The pixel's n-th sample is the point at offset + n.
- `log2spp` is `targetSamples` rounded up to a power of 2, at most 20. The tile shrinks so that the offsets fit in 32 bits. Changing the target restarts accumulation, but only for this method.
- Every pixel shares the Rng state, so each use has the same Owen scramble. The index shuffle in `rnd2` then scrambles the offset-plus-sample index, which keeps partial renders unbiased but not blue.
- Blue only appears when the pixel has all of its planned samples.

## Check on the GPU (8 samples, ball and floor, edges masked, error against 2048 samples)
- Share of the error's power at the lowest frequencies (radius under 8 of 32): 0.05 for independent pixels, 0.04 for both methods. The next band falls from 0.16 to 0.11 for both.
- A modest effect at 8 samples. The user found Hierarchical denoises better than Rotation.

## Code
- `src/render/blue_noise.ts`: void and cluster on a torus (sigma 1.5, deterministic start), and the hierarchical method's sample planning.
- `Frame.limits.z` is 0 (off), 1 (rotation) or 2 (hierarchical); `limits.w` is the hierarchical log2spp. Both are in the uniform key and are 0 for the preview kernel.
- The tile's ranks are a uniform buffer at group 1, binding 7 (`GpuResources.blue`), two 16 bit ranks per word. `tools/path_check/gpu.mjs` binds it too.
- `rng_init` and `rnd2` in `kernels/path.ts` do the rest. The preview kernel is unchanged.
- `RenderSettings.useBlue` and `blueMethod` (`BlueMethod`) are saved in `implicit.RenderSettings`.

## Checks
- `tests/blue_noise.test.ts`: ranks are a permutation, the lowest tenth is spread out, and the tile size fits.
- `tests/path_model.test.ts`: the method changes the key, and the sample target changes it only for Hierarchical.
