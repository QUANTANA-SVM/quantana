// A light sculpture viewed through diagonal ribbed glass. The low-resolution
// scene and the full-resolution refraction pass keep the hero inexpensive to draw.
const vertex = `#version 300 es
const vec2 corners[3] = vec2[3](vec2(-1, -1), vec2(3, -1), vec2(-1, 3));
out vec2 uv;
void main() {
    vec2 position = corners[gl_VertexID];
    uv = position * 0.5 + 0.5;
    gl_Position = vec4(position, 0, 1);
}`;

const sculpture = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 color;
uniform float aspect;
uniform float time;
uniform float scale;
uniform float scroll;
uniform vec2 tilt;

const vec3 night = vec3(6, 4, 6) / 255.0;
mat3 rotateX(float angle) {
    float c = cos(angle), s = sin(angle);
    return mat3(1, 0, 0, 0, c, s, 0, -s, c);
}
mat3 rotateY(float angle) {
    float c = cos(angle), s = sin(angle);
    return mat3(c, 0, -s, 0, 1, 0, s, 0, c);
}

void main() {
    mat3 rotation = rotateX(tilt.x + 0.12 * scroll) * rotateY(tilt.y + 0.18 * scroll);
    mat3 inverseRotation = transpose(rotation);
    vec2 position = uv * 2.0 - 1.0;
    position.y -= 0.24 * scroll;
    vec3 origin = inverseRotation * vec3(0, 0, 25.54 + 2.0 * scroll);
    vec3 ray = inverseRotation * normalize(vec3(position * vec2(aspect, 1) * 0.3153, -1));
    vec3 inverseRay = sign(ray + 1e-8) / max(abs(ray), vec3(1e-5));
    float radius = 3.5 * max(scale, 0.001);
    vec3 low = (-vec3(radius) - origin) * inverseRay;
    vec3 high = (vec3(radius) - origin) * inverseRay;
    vec3 entry = min(low, high);
    vec3 exit = max(low, high);
    float near = max(max(entry.x, entry.y), entry.z);
    float far = min(min(exit.x, exit.y), exit.z);
    if (near > far || far < 0.0) {
        color = vec4(night, 1);
        return;
    }

    vec3 point = origin + near * ray;
    vec3 face = point / radius;
    vec3 normal;
    vec2 surface;
    if (entry.x == near) {
        normal = vec3(sign(face.x), 0, 0);
        surface = face.zy;
    } else if (entry.y == near) {
        normal = vec3(0, sign(face.y), 0);
        surface = face.xz;
    } else {
        normal = vec3(0, 0, sign(face.z));
        surface = face.xy;
    }
    surface = surface * 0.5 + 0.5;
    float phase = 9.735 + 0.11 * time;
    vec2 ripple = surface * 0.3 - 0.5 + vec2(cos(phase), sin(phase * 0.5));
    float pattern = 0.5 + (cos(3.0 * surface.x + phase)
        + cos(surface.x * cos(phase) + surface.y * 5.0 * sin(phase) + phase)
        + sin(sqrt(dot(ripple, ripple) + 1.0) * 20.0 + phase)) / 6.0;
    vec3 mauve = vec3(111, 81, 113) / 255.0;
    vec3 rose = vec3(220, 178, 204) / 255.0;
    vec3 pearl = vec3(255, 247, 232) / 255.0;
    vec3 pigment = mix(mix(mauve, rose, clamp(2.0 * pattern, 0.0, 1.0)), pearl, clamp(2.0 * pattern - 1.0, 0.0, 1.0));
    vec3 light = vec3(-4.5, 5, 10) - rotation * point;
    float brightness = 0.25 + 3.9 * max(0.0, dot(rotation * normal, normalize(light))) / (1.0 + dot(light, light) / 49.0);
    vec3 linear = pow(pigment, vec3(3.0)) * brightness;
    color = vec4(clamp(pow(linear, vec3(0.48)), 0.0, 1.0), 1.0);
}`;

const glass = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
out vec4 color;
uniform sampler2D scene;
uniform vec2 resolution;
uniform vec2 tilt;
uniform float time;
uniform float scroll;

const vec2 diagonal = vec2(-0.7431448, -0.6691306);
const vec2 along = vec2(-diagonal.y, diagonal.x);
const vec3 night = vec3(6, 4, 6) / 255.0;

float grain(vec2 pixel) {
    uvec2 p = uvec2(pixel);
    uint h = p.x ^ (p.y << 16u);
    h ^= h >> 16u;
    h *= 0x7feb352du;
    h ^= h >> 15u;
    h *= 0x846ca68bu;
    h ^= h >> 16u;
    return float(h & 65535u) / 65535.0;
}

float refraction(float rib) {
    const float ior = 1.48;
    float tangent = clamp(rib, -0.995, 0.995);
    float normal = sqrt(1.0 - tangent * tangent);
    float refraction = normal / ior - sqrt(1.0 - tangent * tangent / (ior * ior));
    float x = refraction * tangent;
    float y = refraction * normal - 1.0 / ior;
    float outgoing = clamp(x * ior, -0.98, 0.98);
    return -2.0 * x / y + 0.25 * outgoing / sqrt(1.0 - outgoing * outgoing);
}

vec3 lightAt(vec2 point) {
    return texture(scene, point / resolution + 0.5).rgb;
}

vec3 softenedLight(vec2 point, float pitch, float shift) {
    vec2 streak = along * pitch * 0.25;
    vec3 middle = lightAt(point) * 0.24;
    middle += (lightAt(point + streak * 0.28) + lightAt(point - streak * 0.28)) * 0.18;
    middle += (lightAt(point + streak * 0.62) + lightAt(point - streak * 0.62)) * 0.13;
    middle += (lightAt(point + streak) + lightAt(point - streak)) * 0.07;
    vec2 separation = diagonal * shift;
    middle.g = mix(middle.g, (lightAt(point + separation * 0.44).g + lightAt(point + separation * 0.68).g) * 0.5, 0.7);
    middle.b = (lightAt(point + separation * 0.70).b + lightAt(point + separation).b) * 0.5;
    return middle;
}

void main() {
    vec2 pixel = (uv - 0.5) * resolution;
    float pitch = resolution.y / 10.1;
    float rib = fract(dot(pixel, diagonal) / pitch) * 2.0 - 1.0;
    float offset = refraction(rib) * pitch;
    vec2 position = pixel / resolution.y;
    vec2 drift = vec2(sin(position.y * 4.0 + 1.2 * sin(position.x * 3.2 + time * 0.25)),
        sin(position.x * 4.0 - 1.2 * sin(position.y * 3.0 - time * 0.2) + 2.0));
    float noise = grain(gl_FragCoord.xy) - 0.5;
    float spread = smoothstep(0.5, 22.0, time) * 0.32;
    vec2 shifted = pixel + drift * pitch * (spread + 0.25 * scroll) + tilt * pitch * 0.14;
    shifted += vec2(noise, grain(gl_FragCoord.yx + 17.0) - 0.5) * pitch * 0.25;
    vec3 result = softenedLight(shifted + diagonal * offset, pitch, offset * 0.30);
    float maxValue = max(result.r, max(result.g, result.b));
    result += noise * 0.15 * smoothstep(0.035, 0.42, maxValue) * (1.0 - 0.45 * maxValue);
    float luminance = dot(max(result - night, 0.0), vec3(0.2126, 0.7152, 0.0722));
    vec3 mauve = vec3(0.57, 0.41, 0.56);
    vec3 rose = vec3(0.87, 0.66, 0.80);
    vec3 pearl = vec3(1.0, 0.95, 0.89);
    vec3 tint = mix(mauve, rose, smoothstep(0.07, 0.48, luminance));
    tint = mix(tint, pearl, smoothstep(0.49, 0.84, luminance));
    result = night + luminance * tint * 0.87;
    float edges = smoothstep(0.0, 0.07, uv.x) * (1.0 - smoothstep(0.93, 1.0, uv.x));
    color = vec4(mix(night, clamp(result, 0.0, 1.0), edges), 1.0);
}`;

function compile(gl, kind, source) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    const message = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(message);
}

function link(gl, source) {
    const vert = compile(gl, gl.VERTEX_SHADER, vertex);
    const frag = compile(gl, gl.FRAGMENT_SHADER, source);
    const program = gl.createProgram();
    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    gl.deleteShader(vert);
    gl.deleteShader(frag);
    if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
    const message = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(message);
}

export function createHeroLight(canvas) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
    if (!gl) return null;
    const sourcePass = link(gl, sculpture);
    const glassPass = link(gl, glass);
    const scene = gl.createTexture();
    const target = gl.createFramebuffer();
    const source = Object.fromEntries(['aspect', 'time', 'scale', 'scroll', 'tilt'].map(name => [name, gl.getUniformLocation(sourcePass, name)]));
    const refraction = Object.fromEntries(['resolution', 'time', 'scroll', 'tilt', 'scene'].map(name => [name, gl.getUniformLocation(glassPass, name)]));
    let sourceWidth = 0, sourceHeight = 0;

    gl.bindTexture(gl.TEXTURE_2D, scene);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scene, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    function resize(width, height) {
        canvas.width = width;
        canvas.height = height;
        sourceWidth = Math.max(1, Math.round(width * 0.43));
        sourceHeight = Math.max(1, Math.round(height * 0.43));
        gl.bindTexture(gl.TEXTURE_2D, scene);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sourceWidth, sourceHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }

    function draw(time, scale, scroll, x, y) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, sourceWidth, sourceHeight);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.useProgram(sourcePass);
        gl.uniform1f(source.aspect, canvas.width / canvas.height);
        gl.uniform1f(source.time, time);
        gl.uniform1f(source.scale, scale);
        gl.uniform1f(source.scroll, scroll);
        gl.uniform2f(source.tilt, x, y);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(glassPass);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, scene);
        gl.uniform1i(refraction.scene, 0);
        gl.uniform2f(refraction.resolution, canvas.width, canvas.height);
        gl.uniform1f(refraction.time, time);
        gl.uniform1f(refraction.scroll, scroll);
        gl.uniform2f(refraction.tilt, x, y);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function dispose() {
        gl.deleteFramebuffer(target);
        gl.deleteTexture(scene);
        gl.deleteProgram(sourcePass);
        gl.deleteProgram(glassPass);
    }

    return { resize, draw, dispose };
}
