import assert from "node:assert/strict";
import { test } from "node:test";
import { activateDeferredImages, initializeMedia } from "./media-client";

test("page replacement preserves pending lazy images and releases removed ones", async (t) => {
	class Image {
		isConnected = true;
		loading = "lazy";
		dataset: DOMStringMap = { mediaSrc: "/lazy.webp" };
		src = "";
		addEventListener() {}
		closest() {
			return null;
		}
	}
	const observed = new Map<Image, Observer>();
	class Observer {
		constructor(private readonly callback: IntersectionObserverCallback) {}
		observe(image: Image) {
			observed.set(image, this);
		}
		disconnect() {
			for (const [image, observer] of observed) {
				if (observer === this) observed.delete(image);
			}
		}
		enter() {
			this.callback(
				[{ isIntersecting: true } as IntersectionObserverEntry],
				this as unknown as IntersectionObserver,
			);
		}
	}
	t.mock.method(
		globalThis,
		"fetch",
		async () => new Response(null, { status: 404 }),
	);
	const globals = { HTMLImageElement: Image, IntersectionObserver: Observer };
	for (const [name, value] of Object.entries(globals)) {
		const previous = Object.getOwnPropertyDescriptor(globalThis, name);
		Reflect.set(globalThis, name, value);
		t.after(() => {
			if (previous) Object.defineProperty(globalThis, name, previous);
			else Reflect.deleteProperty(globalThis, name);
		});
	}
	const retained = new Image();
	const moved = new Image();
	const root = {
		querySelectorAll: (selector: string) =>
			selector === "img[data-media-src]"
				? [retained, moved].filter((image) => image.isConnected)
				: [],
	} as unknown as ParentNode;

	activateDeferredImages(root);
	const retainedObserver = observed.get(retained);
	const staleObserver = observed.get(moved);
	assert.ok(retainedObserver);
	assert.ok(staleObserver);

	moved.isConnected = false;
	activateDeferredImages(root);
	assert.equal(observed.get(retained), retainedObserver);
	assert.equal(observed.has(moved), false);

	moved.isConnected = true;
	activateDeferredImages(root);
	const newObserver = observed.get(moved);
	assert.ok(newObserver);
	assert.notEqual(newObserver, staleObserver);
	staleObserver.enter();
	assert.equal(moved.src, "");
	newObserver.enter();
	retainedObserver.enter();
	assert.equal(moved.src, "/lazy.webp");
	assert.equal(retained.src, "/lazy.webp");
	assert.equal(observed.size, 0);
	await initializeMedia();
});
