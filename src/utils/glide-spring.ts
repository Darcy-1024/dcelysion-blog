/**
 * 双独立弹簧物理引擎（参考 cosZone/astro-koharu src/lib/glide.ts）。
 *
 * 供顶栏滑动胶囊（navbar-pill.ts）与阅读目录滑行游标（toc-utils.ts）共用：
 * - 中心点与尺寸各自独立弹簧积分（1/240s 固定步长半隐式 Euler），中途改目标保留动量；
 * - 按中心速度比例向运动方向 70% 前倾拉伸（上限 25% 尺寸），到位平滑消融。
 */

export interface GlideSpan {
	left: number;
	right: number;
}

export interface GlideSpring {
	stiffness: number;
	damping: number;
}

export interface GlideFeel {
	center: GlideSpring;
	size: GlideSpring;
	/** 每 px/s 速度附加的拉伸像素数 */
	stretch: number;
	/** 拉伸长度上限（占当前尺寸的比例） */
	maxStretch: number;
}

export interface GlideState {
	center: number;
	centerVelocity: number;
	size: number;
	sizeVelocity: number;
}

export const LIVELY_GLIDE_FEEL: GlideFeel = {
	center: { stiffness: 520, damping: 37 },
	size: { stiffness: 520, damping: 42 },
	stretch: 0.02,
	maxStretch: 0.25,
};

const STEP_SECONDS = 1 / 240;
const MAX_ELAPSED_SECONDS = 1 / 15;
const REST_DISTANCE = 0.25;
const REST_SPEED = 4;
const STRETCH_LEAN = 0.7;

export function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

export function glideAt(span: GlideSpan): GlideState {
	return {
		center: (span.left + span.right) / 2,
		centerVelocity: 0,
		size: span.right - span.left,
		sizeVelocity: 0,
	};
}

export function stepGlide(
	state: GlideState,
	target: GlideSpan,
	feel: GlideFeel,
	elapsedMs: number,
): GlideState {
	const targetCenter = (target.left + target.right) / 2;
	const targetSize = target.right - target.left;
	const elapsed = Math.min(Math.max(elapsedMs, 0) / 1000, MAX_ELAPSED_SECONDS);
	const steps = Math.max(1, Math.round(elapsed / STEP_SECONDS));
	const dt = elapsed / steps;
	let { center, centerVelocity, size, sizeVelocity } = state;

	for (let i = 0; i < steps; i++) {
		centerVelocity +=
			(feel.center.stiffness * (targetCenter - center) -
				feel.center.damping * centerVelocity) *
			dt;
		center += centerVelocity * dt;
		sizeVelocity +=
			(feel.size.stiffness * (targetSize - size) -
				feel.size.damping * sizeVelocity) *
			dt;
		size += sizeVelocity * dt;
	}

	return { center, centerVelocity, size, sizeVelocity };
}

export function isGlideAtRest(state: GlideState, target: GlideSpan): boolean {
	return (
		Math.abs(state.center - (target.left + target.right) / 2) < REST_DISTANCE &&
		Math.abs(state.size - (target.right - target.left)) < REST_DISTANCE &&
		Math.abs(state.centerVelocity) < REST_SPEED &&
		Math.abs(state.sizeVelocity) < REST_SPEED
	);
}

export function glideSpan(state: GlideState, feel: GlideFeel): GlideSpan {
	const size = Math.max(state.size, 0);
	const stretch = Math.min(
		Math.abs(state.centerVelocity) * feel.stretch,
		size * feel.maxStretch,
	);
	const ahead = stretch * STRETCH_LEAN;
	const behind = stretch - ahead;
	const half = size / 2;
	return state.centerVelocity >= 0
		? { left: state.center - half - behind, right: state.center + half + ahead }
		: {
				left: state.center - half - ahead,
				right: state.center + half + behind,
			};
}
