function measureTrack(rays, offset = 0) {
  const segments = [];
  let length = offset;
  for (const ray of rays) {
    if (!ray) continue;
    const dx = ray.x2 - ray.x1;
    const dy = ray.y2 - ray.y1;
    const distance = Math.hypot(dx, dy);
    if (distance < .01) continue;
    segments.push({ ray, distance, start: length, heading: Math.atan2(dy, dx) });
    length += distance;
  }
  return { segments, start: offset, end: length };
}

function followTrack(trace, splitter) {
  const escape = trace.rays.reduce((strongest, ray) =>
    (ray.kind === 'escape' || ray.kind === 'water') && ray.power > (strongest?.power ?? 0) ? ray : strongest, null);
  const output = splitter ? splitter.outputRay : trace.receiver.branch;
  const captured = splitter ? splitter.sensors.a.hit || splitter.sensors.b.hit : trace.ready;
  const tail = output && (captured || output.power >= (escape?.power ?? 0)) ? output : escape;
  const joinedAt = tail ? trace.main.findIndex(ray => Math.hypot(ray.x2 - tail.x1, ray.y2 - tail.y1) < .12) : -1;
  const main = measureTrack(joinedAt < 0 ? trace.main : [...trace.main.slice(0, joinedAt + 1), tail]);
  const branches = [];
  const arrivals = [];
  const contacts = [];
  for (const [index, segment] of main.segments.entries()) {
    const { ray, distance, start } = segment;
    const event = trace.events.find(point => Math.hypot(point.x - ray.x2, point.y - ray.y2) < .12);
    if (event && ['tir', 'split', 'blocked', 'end'].includes(event.type)) {
      contacts.push({ ...event, kind: event.type, heading: main.segments[index + 1]?.heading ?? segment.heading, at: start + distance });
    }
  }
  if (splitter?.intercepted && tail === output) {
    contacts.push({ ...splitter.impact, kind: 'split', heading: main.segments.at(-1).heading, at: main.end });
    for (const key of ['a', 'b']) {
      const track = measureTrack([splitter.paths[key]], main.end);
      if (track.segments.length === 0) continue;
      branches.push(track);
      const sensor = splitter.sensors[key];
      if (sensor.hit) arrivals.push({ x: sensor.x, y: sensor.y, sensor: key, power: sensor.power,
        heading: track.segments[0].heading, at: track.end });
    }
  } else if (splitter?.sensors.a.hit && tail === output) {
    const sensor = splitter.sensors.a;
    arrivals.push({ x: sensor.x, y: sensor.y, sensor: 'a', power: sensor.power,
      heading: main.segments.at(-1).heading, at: main.end });
  } else if (!splitter && trace.ready && tail === output) {
    arrivals.push({ x: bench.receiverX, y: trace.receiver.y, power: trace.receiver.power, heading: main.segments.at(-1).heading, at: main.end });
  }
  const tracks = [main, ...branches];
  const length = Math.max(...tracks.map(track => track.end));
  return { tracks, contacts, arrivals, length,
    rays: tracks.flatMap(track => track.segments.map(segment => segment.ray)) };
}

function trackPoint(track, distance) {
  const segment = track.segments.find(item => distance < item.start + item.distance) ?? track.segments.at(-1);
  const t = clamp((distance - segment.start) / segment.distance, 0, 1);
  const { ray } = segment;
  return { x: ray.x1 + (ray.x2 - ray.x1) * t, y: ray.y1 + (ray.y2 - ray.y1) * t,
    heading: segment.heading, power: ray.power };
}

function pulseHeads(pulse, distance) {
  return pulse.tracks.filter(track => distance >= track.start && distance <= track.end && track.segments.length).map(track => {
    const start = Math.max(track.start, distance - 168);
    const samples = track.segments.map(segment => segment.start).filter(at => at > start && at < distance);
    for (let at = start; at < distance; at += 13) samples.push(at);
    samples.push(distance);
    samples.sort((a, b) => a - b);
    const trail = samples.map(at => ({ ...trackPoint(track, at), a: 1 - (distance - at) / 168, hue: pulse.hue }));
    return { ...trackPoint(track, distance), trail, active: true, hue: pulse.hue };
  });
}
