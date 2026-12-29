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
uniform highp sampler2D uCurrent;
uniform highp sampler2D uTarget;
uniform vec2 uAspect;
uniform vec3 uPhase;
uniform float uTransition;
uniform float uStagger;
uniform float uDark;
uniform float uRelax;
uniform vec2 uAudio;
uniform bool uDecodeSrgb;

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

vec3 decodeSrgb(vec3 encoded) {
	return mix(
		pow((encoded + 0.055) / 1.055, vec3(2.4)),
		encoded / 12.92,
		lessThanEqual(encoded, vec3(0.04045))
	);
}

void main() {
	float zoom = 1.0 - 0.055 * uRelax - 0.035 * uAudio.x;
	vec2 centeredUV = 0.5 + (vUV - 0.5) * zoom;
	vec2 p = aspectCorrect(centeredUV);
	vec2 center = vec2(-0.12 * uAspect.x, 0.02);
	vec2 radial = p - center;
	float envelope = 1.0 / (1.0 + 1.6 * dot(radial, radial));
	float foldScale = mix(1.0, 0.72, uRelax);
	float angle = uPhase.z + 0.21 * foldScale * envelope * sin(dot(radial, vec2(2.3, 1.7)));
	float s = sin(angle);
	float c = cos(angle);
	vec2 q = mix(p, center + mat2(c, s, -s, c) * radial, 0.26 * foldScale * envelope);
	q.x += 0.091 * foldScale * sin(4.15 * q.y + 1.3 * q.x + uPhase.x);
	q.y += 0.075 * foldScale * sin(4.05 * q.x - 1.8 * q.y - uPhase.x + 1.4);
	q += 0.039 * foldScale * vec2(
		sin(dot(q, vec2(1.6, -2.1)) - uPhase.y + 0.9),
		cos(dot(q, vec2(2.25, 1.35)) + uPhase.y)
	);
	float right = smoothstep(0.45, 1.0, vUV.x);
	float motionMask = 1.0 - 0.38 * right;
	vec2 baseUV = mix(vec2(0.14), vec2(0.86), centeredUV);
	vec2 offset = (q - p) / uAspect * motionMask;
	vec2 margin = mix(baseUV - 0.04, 0.96 - baseUV, greaterThanEqual(offset, vec2(0.0)));
	// Compress the displacement smoothly before it reaches the texture boundary.
	vec2 relativeOffset = offset / margin;
	vec2 sampleUV = baseUV + offset * inversesqrt(1.0 + relativeOffset * relativeOffset);
	vec3 current = texture(uCurrent, sampleUV).rgb;
	vec3 target = texture(uTarget, sampleUV).rgb;
	if (uDecodeSrgb) {
		current = decodeSrgb(current);
		target = decodeSrgb(target);
	}
	float t = uTransition;
	float amplitude = uStagger * 4.0 * t * (1.0 - t);
	if (amplitude > 0.0) {
		float staggerField = 0.5 * (sin(2.4 * sampleUV.x + 1.7 * sampleUV.y)
			+ cos(1.9 * sampleUV.x - 2.6 * sampleUV.y));
		t += amplitude * staggerField;
	}
	float tLocal = smoothstep(0.0, 1.0, clamp(t, 0.0, 1.0));
	vec3 color = mix(current, target, tLocal);
	vec2 corner = abs(2.0 * vUV - 1.0);
	float protection = 0.64 * right + 0.36 * smoothstep(0.18, 1.0, corner.x * corner.y);
	// Subtle perceptual saturation lift on bright audio passages and gentle calm when paused.
	float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
	float satScale = 1.0 + uAudio.y * 0.14 * (1.0 - 0.65 * protection) - uRelax * 0.06 * uDark;
	color = max(mix(vec3(luma), color, satScale), 0.0);
	color = mix(mix(color, vec3(1.0), protection * 0.047),
		color * (1.0 - protection * 0.14), uDark);
	float dither = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy),
		vec2(0.06711056, 0.00583715)))) - 0.5;
	color = encodeSrgb(color) + dither * (0.75 / 255.0);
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
	const stagger = gl.getUniformLocation(program, "uStagger");
	const dark = gl.getUniformLocation(program, "uDark");
	const relax = gl.getUniformLocation(program, "uRelax");
	const audio = gl.getUniformLocation(program, "uAudio");
	const decodeSrgb = gl.getUniformLocation(program, "uDecodeSrgb");
	const formats = [gl.RGBA16F, gl.SRGB8_ALPHA8, gl.RGBA8];
	let formatIndex = 0;
	let bytes: Uint8Array | undefined;

	const upload = (index: number, field: BackgroundField, format: number) => {
		gl.activeTexture(gl.TEXTURE0 + index);
		const useFloat = format === gl.RGBA16F;
		let pixels: BackgroundField | Uint8Array = field;
		if (!useFloat) {
			bytes ??= new Uint8Array(field.length);
			for (let i = 0; i < field.length; i++) {
				const value = Math.max(0, Math.min(1, field[i]));
				let encoded = value;
				if (i % 4 !== 3) {
					encoded =
						value <= 0.0031308
							? 12.92 * value
							: 1.055 * value ** (1 / 2.4) - 0.055;
				}
				bytes[i] = Math.round(255 * encoded);
			}
			pixels = bytes;
		}
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			format,
			FIELD_SIZE,
			FIELD_SIZE,
			0,
			gl.RGBA,
			useFloat ? gl.FLOAT : gl.UNSIGNED_BYTE,
			pixels,
		);
	};
	const uploadPair = (
		current: BackgroundField,
		target: BackgroundField,
		format: number,
	) => {
		while (!gl.isContextLost() && gl.getError() !== gl.NO_ERROR) {
			// Discard errors from earlier operations before testing this format.
		}
		if (gl.isContextLost()) return false;
		upload(0, current, format);
		upload(1, target, format);
		return gl.getError() === gl.NO_ERROR && !gl.isContextLost();
	};

	return {
		release,
		setFields(current: BackgroundField, target: BackgroundField) {
			while (!gl.isContextLost()) {
				const format = formats[formatIndex];
				if (uploadPair(current, target, format)) {
					gl.uniform1i(decodeSrgb, Number(format === gl.RGBA8));
					return true;
				}
				if (formatIndex === formats.length - 1) break;
				formatIndex++;
			}
			return false;
		},
		draw(
			width: number,
			height: number,
			phaseA: number,
			phaseB: number,
			phaseC: number,
			mix: number,
			darkMix: number,
			staggerMix: number,
			relaxAmount: number,
			audioZoom: number,
			audioColor: number,
		) {
			const shortSide = Math.min(width, height);
			gl.uniform2f(aspect, width / shortSide, height / shortSide);
			gl.uniform3f(phase, phaseA, phaseB, phaseC);
			gl.uniform1f(transition, mix);
			gl.uniform1f(stagger, staggerMix);
			gl.uniform1f(dark, darkMix);
			gl.uniform1f(relax, relaxAmount);
			gl.uniform2f(audio, audioZoom, audioColor);
			gl.drawArrays(gl.TRIANGLES, 0, 3);
		},
	};
}

interface MusicBackgroundRenderer {
	readonly available: boolean;
	destroy(): void;
	setFields(current: BackgroundField, target: BackgroundField): boolean;
	draw(
		phaseA: number,
		phaseB: number,
		phaseC: number,
		mix: number,
		dark: number,
		stagger: number,
		relax: number,
		audioZoom: number,
		audioColor: number,
	): boolean;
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
		draw(
			phaseA,
			phaseB,
			phaseC,
			mix,
			dark,
			stagger,
			relax,
			audioZoom,
			audioColor,
		) {
			if (!resources || context.isContextLost()) return false;
			const { drawingBufferWidth: width, drawingBufferHeight: height } =
				context;
			if (!width || !height) return false;
			context.viewport(0, 0, width, height);
			resources.draw(
				width,
				height,
				phaseA,
				phaseB,
				phaseC,
				mix,
				dark,
				stagger,
				relax,
				audioZoom,
				audioColor,
			);
			return true;
		},
	};
}
