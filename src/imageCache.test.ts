import assert from "node:assert/strict";
import test from "node:test";

import {
  THUMB_LIMIT,
  clearImageCache,
  getThumb,
  hasThumb,
  invalidateThumb,
  pinThumb,
  putThumb,
  unpinThumb,
} from "./imageCache.ts";
import type { ThumbPayload } from "./types.ts";

function fakePayload(path: string): ThumbPayload {
  return {
    path,
    width: 1600,
    height: 1067,
    orientation: 1,
    fullWidth: 6000,
    fullHeight: 4000,
    generated: false,
    blob: new Blob(["jpeg"], { type: "image/jpeg" }),
  };
}

test("evicting thumbnails beyond THUMB_LIMIT revokes Blob URLs and spares pinned photos", () => {
  const revoked: string[] = [];
  let counter = 0;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  URL.createObjectURL = () => `blob:test-${++counter}`;
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };

  try {
    clearImageCache();

    // Pin the very first photo so eviction must skip it and evict #1 instead.
    pinThumb("photo-0.arw");
    for (let i = 0; i <= THUMB_LIMIT; i += 1) {
      putThumb(fakePayload(`photo-${i}.arw`));
    }

    assert.equal(hasThumb("photo-0.arw"), true, "pinned photo must stay cached");
    assert.equal(hasThumb("photo-1.arw"), false, "oldest unpinned photo must be evicted");
    assert.equal(revoked.length, 1, "evicted Blob URL must be revoked");
    assert.equal(revoked[0], "blob:test-2");

    // Invalidate a cached unpinned photo.
    const url2 = getThumb("photo-2.arw")?.url;
    invalidateThumb("photo-2.arw");
    assert.equal(hasThumb("photo-2.arw"), false);
    assert.ok(url2 && revoked.includes(url2));

    // Unpinning allows clearImageCache to reclaim photo-0.
    unpinThumb("photo-0.arw");
    clearImageCache();
    assert.equal(hasThumb("photo-0.arw"), false);
    assert.ok(revoked.includes("blob:test-1"));
  } finally {
    clearImageCache();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});
