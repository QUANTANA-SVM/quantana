// Project the two orbital planes behind the caption and in front of the render.
const orbitPlanes = [
    { radius: 1, pitch: 0.96, roll: -0.44, color: '#cfb9ce', opacity: 0.22, node: 5.19 },
    { radius: 0.84, pitch: 1.07, roll: 0.79, color: '#f6dfd0', opacity: 0.24, node: 1.83 },
];

export function createHeroLight(canvas) {
    const context = canvas.getContext('2d');
    if (!context) return null;
    let width = 0, height = 0;

    function resize(nextWidth, nextHeight, density) {
        width = nextWidth;
        height = nextHeight;
        canvas.width = Math.round(width * density);
        canvas.height = Math.round(height * density);
        context.setTransform(density, 0, 0, density, 0, 0);
    }

    function draw(x, y, scroll) {
        context.clearRect(0, 0, width, height);
        context.lineWidth = 0.8;
        const radius = Math.min(width * 0.404, height * 0.43);
        const centerX = width * 0.52 + x * 10;
        const centerY = height * 0.49 + y * 8 - scroll * 16;
        for (const plane of orbitPlanes) {
            const pitch = plane.pitch + y * 0.14 - scroll * 0.14;
            const roll = plane.roll + x * 0.09;
            const cosRoll = Math.cos(roll);
            const sinRoll = Math.sin(roll);
            const cosPitch = Math.cos(pitch);
            const sinPitch = Math.sin(pitch);
            function project(angle) {
                const px = Math.cos(angle) * plane.radius;
                const py = Math.sin(angle) * plane.radius;
                const depth = 1 / (1.12 - py * sinPitch * 0.21);
                const projectedY = py * cosPitch;
                return [
                    centerX + (px * cosRoll - projectedY * sinRoll) * radius * depth,
                    centerY + (px * sinRoll + projectedY * cosRoll) * radius * depth,
                ];
            }

            context.strokeStyle = plane.color;
            context.globalAlpha = plane.opacity;
            context.beginPath();
            for (let point = 0; point <= 80; point++) {
                const [px, py] = project(point * Math.PI / 40);
                if (point === 0) context.moveTo(px, py);
                else context.lineTo(px, py);
            }
            context.stroke();
            const [nodeX, nodeY] = project(plane.node + scroll * 1.4);
            context.fillStyle = plane.color;
            context.globalAlpha = 0.86;
            context.beginPath();
            context.arc(nodeX, nodeY, 2.2, 0, Math.PI * 2);
            context.fill();
        }
        context.globalAlpha = 1;
    }

    return { resize, draw };
}
