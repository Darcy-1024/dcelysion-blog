import {
	type BackgroundField,
	FIELD_SIZE,
} from "../utils/music-background-field";

const vertexSource = `#version 300 es
precision highp float;
out vec2 vUV;
void main() {
	vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
	vUV = p;
	gl_Position = vec4(2.0 * p - 1.0, 0.0, 1.0);
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uCurrent;
uniform sampler2D uTarget;
uniform vec2 uAspect;
uniform vec2 uPhase;
uniform float uTransition;
uniform float uDark;

vec2 aspectCorrect(vec2 uv) {
	return (uv - 0.5) * uAspect;
}

vec3 encodeSrgb(vec3 linear) {
	return mix(
		1.055 * pow(max(linear, 0.0), vec3(1.0 / 2.4)) - 0.055,
		12.92 * linear,
		lessThanEqual(linear, vec3(0.0031308))
	);
}

void main() {
	vec2 p = aspectCorrect(vUV);
	vec2 warpA = 0.085 * vec2(
		sin(dot(p, vec2(2.65, 4.15)) + uPhase.x),
		sin(dot(p, vec2(-3.85, 2.25)) - uPhase.x + 1.4)
	);
	vec2 q = p + warpA;
	vec2 warpB = 0.036 * vec2(
		sin(dot(q, vec2(-4.55, 5.35)) - uPhase.y + 0.9),
		sin(dot(q, vec2(5.65, 3.45)) + uPhase.y)
	);
	vec2 edge = 4.0 * vUV * (1.0 - vUV);
	vec2 sampleUV = clamp(
		mix(vec2(0.08), vec2(0.92), vUV) + edge * (warpA + warpB) / uAspect,
		vec2(0.06), vec2(0.94)
	);
	vec3 color = mix(
		texture(uCurrent, sampleUV).rgb,
		texture(uTarget, sampleUV).rgb,
		uTransition
	);
	float right = smoothstep(0.45, 1.0, vUV.x);
	vec2 corner = abs(2.0 * vUV - 1.0);
	float protection = 0.64 * right + 0.36 * smoothstep(0.18, 1.0, corner.x * corner.y);
	color = mix(mix(color, vec3(1.0), protection * 0.047),
		color * (1.0 - protection * 0.14), uDark);
	float dither = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy),
		vec2(0.06711056, 0.00583715)))) - 0.5;
	color = encodeSrgb(color) + dither / 255.0;
	outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

type Context = WebGL2RenderingContext;

function compile(gl: Context, type: number, source: string) {
	const shader = gl.createShader(type);
	if (!shader) return null;
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
	gl.deleteShader(shader);
	return null;
}

function createProgram(gl: Context) {
	const vertex = compile(gl, gl.VERTEX_SHADER, vertexSource);
	const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
	const program = vertex && fragment ? gl.createProgram() : null;
	if (program && vertex && fragment) {
		gl.attachShader(program, vertex);
		gl.attachShader(program, fragment);
		gl.linkProgram(program);
		gl.detachShader(program, vertex);
		gl.detachShader(program, fragment);
	}
	gl.deleteShader(vertex);
	gl.deleteShader(fragment);
	if (program && gl.getProgramParameter(program, gl.LINK_STATUS))
		return program;
	gl.deleteProgram(program);
	return null;
}

function createResources(gl: Context) {
	const program = createProgram(gl);
	const vao = gl.createVertexArray();
	const currentTex = gl.createTexture();
	const targetTex = gl.createTexture();
	const release = () => {
		gl.deleteTexture(currentTex);
		gl.deleteTexture(targetTex);
		gl.deleteVertexArray(vao);
		gl.deleteProgram(program);
	};
	if (!program || !vao || !currentTex || !targetTex) {
		release();
		return null;
	}

	gl.useProgram(program);
	gl.bindVertexArray(vao);
	gl.disable(gl.DITHER);
	for (const [index, texture] of [currentTex, targetTex].entries()) {
		gl.activeTexture(gl.TEXTURE0 + index);
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
	}
	gl.uniform1i(gl.getUniformLocation(program, "uCurrent"), 0);
	gl.uniform1i(gl.getUniformLocation(program, "uTarget"), 1);
	const aspect = gl.getUniformLocation(program, "uAspect");
	const phase = gl.getUniformLocation(program, "uPhase");
	const transition = gl.getUniformLocation(program, "uTransition");
	const dark = gl.getUniformLocation(program, "uDark");
	let useFloat = true;
	let bytes: Uint8Array | undefined;

	const upload = (index: number, field: BackgroundField) => {
		gl.activeTexture(gl.TEXTURE0 + index);
		let pixels: BackgroundField | Uint8Array = field;
		if (!useFloat) {
			bytes ??= new Uint8Array(field.length);
			for (let i = 0; i < field.length; i++) {
				bytes[i] = Math.round(255 * Math.max(0, Math.min(1, field[i])));
			}
			pixels = bytes;
		}
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			useFloat ? gl.RGBA16F : gl.RGBA8,
			FIELD_SIZE,
			FIELD_SIZE,
			0,
			gl.RGBA,
			useFloat ? gl.FLOAT : gl.UNSIGNED_BYTE,
			pixels,
		);
	};
	const uploadPair = (current: BackgroundField, target: BackgroundField) => {
		upload(0, current);
		upload(1, target);
		return gl.getError() === gl.NO_ERROR && !gl.isContextLost();
	};

	return {
		release,
		setFields(current: BackgroundField, target: BackgroundField) {
			if (uploadPair(current, target)) return true;
			if (!useFloat || gl.isContextLost()) return false;
			useFloat = false;
			return uploadPair(current, target);
		},
		draw(
			width: number,
			height: number,
			phaseA: number,
			phaseB: number,
			mix: number,
			darkMix: number,
		) {
			const shortSide = Math.min(width, height);
			gl.uniform2f(aspect, width / shortSide, height / shortSide);
			gl.uniform2f(phase, phaseA, phaseB);
			gl.uniform1f(transition, mix);
			gl.uniform1f(dark, darkMix);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		},
	};
}

interface MusicBackgroundRenderer {
	readonly available: boolean;
	destroy(): void;
	setFields(current: BackgroundField, target: BackgroundField): boolean;
	draw(phaseA: number, phaseB: number, mix: number, dark: number): boolean;
}

export function createMusicBackgroundRenderer(
	canvas: HTMLCanvasElement,
	onAvailability: (ready: boolean) => void,
): MusicBackgroundRenderer | null {
	let gl: Context | null;
	try {
		gl = canvas.getContext("webgl2", {
			alpha: false,
			antialias: false,
			depth: false,
			stencil: false,
			preserveDrawingBuffer: false,
			powerPreference: "low-power",
		});
	} catch {
		return null;
	}
	if (!gl) return null;
	const context = gl;
	let resources = createResources(context);
	let destroyed = false;
	let restorations = 0;

	const onLost = (event: Event) => {
		event.preventDefault();
		resources = null;
		onAvailability(false);
	};
	const onRestored = () => {
		if (destroyed || restorations >= 2) return;
		restorations++;
		resources = createResources(context);
		onAvailability(Boolean(resources));
	};
	canvas.addEventListener("webglcontextlost", onLost);
	canvas.addEventListener("webglcontextrestored", onRestored);

	const destroy = () => {
		if (destroyed) return;
		destroyed = true;
		canvas.removeEventListener("webglcontextlost", onLost);
		canvas.removeEventListener("webglcontextrestored", onRestored);
		resources?.release();
		resources = null;
		context.getExtension("WEBGL_lose_context")?.loseContext();
	};
	if (!resources && !context.isContextLost()) {
		destroy();
		return null;
	}
	return {
		destroy,
		get available() {
			return resources !== null;
		},
		setFields(current: BackgroundField, target: BackgroundField) {
			return resources?.setFields(current, target) ?? false;
		},
		draw(phaseA: number, phaseB: number, mix: number, dark: number) {
			if (!resources || context.isContextLost()) return false;
			const { drawingBufferWidth: width, drawingBufferHeight: height } =
				context;
			if (!width || !height) return false;
			context.viewport(0, 0, width, height);
			resources.draw(width, height, phaseA, phaseB, mix, dark);
			return true;
		},
	};
}
