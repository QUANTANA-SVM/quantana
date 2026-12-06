const TAU = Math.PI * 2;
const pearl = [246, 223, 218];
const mauve = [180, 139, 173];
const bronze = [198, 155, 132];
const edge = 'rgba(248, 217, 231, .23)';

function rotate(pitch, yaw, roll = 0) {
    const cx = Math.cos(pitch), sx = Math.sin(pitch);
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cz = Math.cos(roll), sz = Math.sin(roll);
    return ([x, y, z]) => {
        const tx = x * cy + z * sy;
        const tz = z * cy - x * sy;
        const ty = y * cx - tz * sx;
        return [tx * cz - ty * sz, tx * sz + ty * cz, y * sx + tz * cx];
    };
}

function normal([a, b, c]) {
    const [x, y, z] = b.map((coordinate, axis) => coordinate - a[axis]);
    const [u, v, w] = c.map((coordinate, axis) => coordinate - a[axis]);
    const perpendicular = [y * w - z * v, z * u - x * w, x * v - y * u];
    const length = Math.hypot(...perpendicular);
    return perpendicular.map(coordinate => coordinate / length);
}

function tint(channels, light) {
    return `rgb(${channels.map(channel => Math.min(255, Math.round(channel * light))).join(' ')})`;
}

function path(context, points, closed = false) {
    context.beginPath();
    context.moveTo(...points[0]);
    for (const point of points.slice(1)) context.lineTo(...point);
    if (closed) context.closePath();
}

function drawSurfaces(context, surfaces, view, project) {
    const faces = surfaces.map(surface => {
        const vertices = surface.vertices.map(view);
        return { ...surface, vertices, normal: normal(vertices), depth: vertices.reduce((sum, point) => sum + point[2], 0) / vertices.length };
    }).filter(surface => surface.normal[2] > 0).sort((a, b) => a.depth - b.depth);

    for (const face of faces) {
        const points = face.vertices.map(project);
        const [nx, ny, nz] = face.normal;
        const diffuse = Math.max(0, -nx * .36 + ny * .64 + nz * .54);
        const light = (.27 + diffuse * .66 + nz ** 5 * .25) * face.finish;
        const low = points.reduce((top, point) => point[1] < top[1] ? point : top);
        const high = points.reduce((bottom, point) => point[1] > bottom[1] ? point : bottom);
        const shade = context.createLinearGradient(low[0], low[1], high[0] + .1, high[1] + .1);
        shade.addColorStop(0, tint(face.color, light + .25));
        shade.addColorStop(.55, tint(face.color, light * .84));
        shade.addColorStop(1, tint(face.color, light * .52));

        path(context, points, true);
        context.fillStyle = shade;
        context.fill();
        context.strokeStyle = edge;
        context.lineWidth = .65;
        context.stroke();
        if (face.traces) {
            context.save();
            context.clip();
            context.strokeStyle = 'rgba(255, 233, 227, .48)';
            for (const trace of face.traces) {
                path(context, trace.map(view).map(project));
                context.stroke();
            }
            context.restore();
        }
    }
}

function crystalFaces() {
    const sides = 8;
    const bands = [[-.92, .13, 0], [-.46, .57, .22], [.23, .62, -.08], [.68, .39, .16], [.96, .13, 0]]
        .map(([height, radius, twist]) => Array.from({ length: sides }, (_, index) => {
            const angle = index * TAU / sides + twist;
            return [Math.sin(angle) * radius, height, Math.cos(angle) * radius];
        }));
    const faces = [];
    for (let band = 0; band < bands.length - 1; band++) {
        const lower = bands[band], upper = bands[band + 1];
        for (let index = 0; index < sides; index++) {
            const next = (index + 1) % sides;
            faces.push(
                { vertices: [lower[index], lower[next], upper[index]], color: index % 3 === 0 ? pearl : mauve, finish: 1 },
                { vertices: [lower[next], upper[next], upper[index]], color: index % 3 === 1 ? pearl : mauve, finish: .77 },
            );
        }
    }
    faces.push(
        { vertices: bands[0].slice().reverse(), color: mauve, finish: .7 },
        { vertices: bands[bands.length - 1], color: pearl, finish: 1 },
    );
    return faces;
}

const crystal = crystalFaces();
const orbits = [
    { radius: 1.3, pitch: .22, yaw: .82, roll: -.47, tone: '233, 195, 223' },
    { radius: 1.35, pitch: 1.1, yaw: -.38, roll: .34, tone: '249, 218, 198' },
    { radius: 1.25, pitch: -.72, yaw: -.55, roll: .83, tone: '219, 180, 213' },
].map(({ radius, pitch, yaw, roll, tone }) => {
    const tilt = rotate(pitch, yaw, roll);
    return {
        tone,
        vertices: Array.from({ length: 65 }, (_, index) => {
            const angle = index * TAU / 64;
            return tilt([radius * Math.cos(angle), radius * Math.sin(angle), 0]);
        }),
    };
});

function drawOrbits(context, rings, project, front) {
    for (const ring of rings) {
        context.beginPath();
        for (let index = 1; index < ring.vertices.length; index++) {
            const from = ring.vertices[index - 1], to = ring.vertices[index];
            if ((from[2] + to[2] >= 0) !== front) continue;
            context.moveTo(...project(from));
            context.lineTo(...project(to));
        }
        context.lineWidth = front ? 1.15 : .65;
        context.strokeStyle = `rgba(${ring.tone}, ${front ? .64 : .21})`;
        context.stroke();

        const node = ring.vertices[18];
        if ((node[2] >= 0) === front) {
            context.fillStyle = `rgba(${ring.tone}, ${front ? .94 : .38})`;
            context.beginPath();
            context.arc(...project(node), front ? 2.8 : 1.7, 0, TAU);
            context.fill();
        }
    }
}

function drawFalcon(context, project, progress, x, y) {
    const view = rotate(-.14 + progress * .38 - y * .14, -.46 + progress * 1.36 + x * .2, -.18 + progress * .1);
    const rings = orbits.map(ring => ({ ...ring, vertices: ring.vertices.map(view) }));
    drawOrbits(context, rings, project, false);
    drawSurfaces(context, crystal, view, project);
    drawOrbits(context, rings, project, true);
}

const plateOutline = [[-1.11, -.52], [-.94, -.69], [.94, -.69], [1.11, -.52],
    [1.11, .52], [.94, .69], [-.94, .69], [-1.11, .52]].reverse();
const circuit = [
    [[-.91, -.32], [-.59, -.32], [-.42, -.14], [-.22, -.14]],
    [[-.91, -.12], [-.64, -.12], [-.48, .04], [-.22, .04]],
    [[-.91, .21], [-.58, .21], [-.40, .1], [-.22, .1]],
    [[.22, -.14], [.42, -.14], [.62, -.39], [.92, -.39]],
    [[.22, -.01], [.62, -.01], [.76, .12], [.92, .12]],
    [[.22, .16], [.55, .16], [.71, .35], [.92, .35]],
    [[-.22, -.22], [.22, -.22], [.22, .22], [-.22, .22], [-.22, -.22]],
    [[-.11, -.11], [.11, -.11], [.11, .11], [-.11, .11], [-.11, -.11]],
];

function plate(height, color, index) {
    const top = plateOutline.map(([x, z]) => [x, height + .075, z]);
    const bottom = plateOutline.map(([x, z]) => [x, height - .075, z]);
    const traces = circuit.map(line => line.map(([x, z]) => [x, height + .075, z]));
    const sides = top.map((vertex, corner) => {
        const next = (corner + 1) % top.length;
        return { vertices: [bottom[corner], bottom[next], top[next], vertex], color, finish: .62 };
    });
    return [
        ...sides,
        { vertices: top, color, traces, finish: .63 + index * .11 },
        { vertices: bottom.slice().reverse(), color, finish: .41 },
    ];
}

function drawSvm(context, project, progress, x, y) {
    const view = rotate(.53 + progress * .13 - y * .13, -.64 + progress * .81 + x * .19, -.07);
    const spread = .39 + progress * .41;
    const layers = [bronze, mauve, pearl].flatMap((color, index) => plate((index - 1) * spread, color, index));

    context.strokeStyle = 'rgba(238, 195, 217, .50)';
    context.lineWidth = 1;
    context.setLineDash([2, 4]);
    for (const [x, z] of [[-.85, -.48], [.85, -.48], [-.85, .48], [.85, .48]]) {
        path(context, [[x, -spread, z], [x, spread, z]].map(view).map(project));
        context.stroke();
    }
    context.setLineDash([]);
    drawSurfaces(context, layers, view, project);
}

export function mountProtocolScene(canvas, kind) {
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    const stage = canvas.parentElement;
    const painter = kind === 'falcon' ? drawFalcon : drawSvm;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    const connection = navigator.connection;
    const life = new AbortController();
    const passive = { passive: true, signal: life.signal };
    let width = 0, height = 0;
    let visible = !('IntersectionObserver' in window);
    let frame = null;
    let x = 0, y = 0;
    let targetX = 0, targetY = 0;

    const motionEnabled = () => !reduced.matches && !connection?.saveData;

    function draw() {
        frame = null;
        if (!width || !height) return;
        const bounds = canvas.getBoundingClientRect();
        const progress = !motionEnabled() ? .52
            : Math.min(1, Math.max(0, (window.innerHeight - bounds.top) / (window.innerHeight + height)));
        x += (targetX - x) * .17;
        y += (targetY - y) * .17;
        if (Math.abs(targetX - x) + Math.abs(targetY - y) > .002) {
            requestDraw();
        } else {
            [x, y] = [targetX, targetY];
        }
        const scale = Math.min(width * .29, height * .337);
        const project = ([x, y, z]) => {
            const depth = 1 / (1 - z * .15);
            return [width * .5 + x * scale * depth, height * .5 - y * scale * depth];
        };
        context.clearRect(0, 0, width, height);
        painter(context, project, progress, x, y);
    }

    function requestDraw() {
        if (visible && !document.hidden && frame === null) frame = requestAnimationFrame(draw);
    }

    function resize() {
        const bounds = canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        width = bounds.width;
        height = bounds.height;
        const density = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.round(width * density);
        canvas.height = Math.round(height * density);
        context.setTransform(density, 0, 0, density, 0, 0);
        requestDraw();
    }

    function synchronize() {
        const active = visible && !document.hidden;
        stage.toggleAttribute('data-ambient', active && motionEnabled());
        if (!active || !motionEnabled()) x = y = targetX = targetY = 0;
        if (active) requestDraw();
        else {
            cancelAnimationFrame(frame);
            frame = null;
        }
    }

    const viewport = 'IntersectionObserver' in window ? new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        synchronize();
    }) : null;
    const geometry = 'ResizeObserver' in window ? new ResizeObserver(resize) : null;
    viewport?.observe(canvas);
    geometry?.observe(canvas);
    resize();
    synchronize();
    stage.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || !motionEnabled()) return;
        const bounds = stage.getBoundingClientRect();
        targetX = Math.min(1, Math.max(-1, (event.clientX - bounds.left) / bounds.width * 2 - 1));
        targetY = Math.min(1, Math.max(-1, (event.clientY - bounds.top) / bounds.height * 2 - 1));
        requestDraw();
    }, passive);
    stage.addEventListener('pointerleave', () => {
        targetX = targetY = 0;
        if (motionEnabled()) requestDraw();
    }, passive);
    window.addEventListener('scroll', () => {
        if (motionEnabled()) requestDraw();
    }, passive);
    window.addEventListener('resize', resize, passive);
    document.addEventListener('visibilitychange', synchronize, passive);
    reduced.addEventListener('change', synchronize, passive);
    connection?.addEventListener('change', synchronize, passive);
    return () => {
        cancelAnimationFrame(frame);
        life.abort();
        viewport?.disconnect();
        geometry?.disconnect();
        stage.removeAttribute('data-ambient');
    };
}
