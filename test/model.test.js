import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('the shipped GLB contains an articulated model and independent clips for all notice states', () => {
  const file = readFileSync(
    new URL('../assets/model/xixi.glb', import.meta.url),
  );
  assert.equal(file.toString('ascii', 0, 4), 'glTF');
  assert.equal(file.readUInt32LE(4), 2);
  assert.equal(file.readUInt32LE(8), file.length);
  const length = file.readUInt32LE(12);
  const model = JSON.parse(file.toString('utf8', 20, 20 + length));
  assert.ok(model.meshes.length > 1);
  const open = model.meshes.find((m) => m.name === 'head').primitives[0];
  const blink = model.meshes.find((m) => m.name === 'Closed eyelids')
    .primitives[0];
  assert.equal(open.indices, blink.indices);
  assert.equal(open.attributes.POSITION, blink.attributes.POSITION);
  assert.notEqual(open.attributes.TEXCOORD_0, blink.attributes.TEXCOORD_0);
  assert.deepEqual(open.targets, blink.targets);
  assert.equal(open.targets.length, 2);
  assert.ok(['head','Blink'].every(name => model.nodes.some(node => node.name === name && node.skin === undefined)));
  const texture =
    model.materials[open.material].pbrMetallicRoughness.baseColorTexture;
  const image = model.images[model.textures[texture.index].source];
  assert.equal(image.mimeType, 'image/jpeg');
  assert.ok(Number.isInteger(image.bufferView));
  const lines = JSON.parse(
    readFileSync(new URL('../assets/voices/lines.json', import.meta.url)),
  );
  const expected = Object.entries(lines).flatMap(([style, voice]) =>
    Object.keys(voice)
      .filter((k) => k !== 'name')
      .map((k) => style + '.' + k),
  );
  const idles = [
    'idle.peek', 'idle.fin', 'idle.toe', 'idle.tail', 'idle.bubbles',
    'idle.nap', 'idle.stretch', 'idle.shell', 'idle.compass', 'idle.twirl',
  ];
  const alternates = expected.map((name) => name + '.alt');
  assert.deepEqual(
    model.animations.map((a) => a.name).sort(),
    [...expected, ...alternates, ...idles].sort(),
  );
  const durations = new Map(model.animations.map((clip) => [
    clip.name, model.accessors[clip.samplers[0].input].max[0],
  ]));
  for (const name of expected)
    assert.equal(durations.get(name), durations.get(name + '.alt'));
  assert.equal(new Set(idles.map((name) => durations.get(name))).size, 1);
  assert.equal(model.skins.length, 1);
  const skin = model.skins[0];
  assert.equal(model.accessors[skin.inverseBindMatrices].count, skin.joints.length);
  assert.equal(skin.joints.filter((i) => model.nodes[i].name === 'Elbow').length, 2);
  const sleeves = model.meshes.filter(mesh => mesh.name.startsWith('Tailored sleeve '));
  assert.equal(sleeves.length, 2);
  const sleeve = sleeves[0].primitives[0];
  assert.ok(model.accessors[sleeve.attributes.JOINTS_0].max[0] < skin.joints.length);
  const weights = model.accessors[sleeve.attributes.WEIGHTS_0];
  const weightView = model.bufferViews[weights.bufferView];
  assert.equal(weights.count, model.accessors[sleeve.attributes.POSITION].count);
  for (let at = 28 + length + weightView.byteOffset, end = at + weightView.byteLength; at < end; at += 16) {
    const sum = [0, 4, 8, 12].reduce((total, i) => total + file.readFloatLE(at + i), 0);
    assert.ok(Math.abs(sum - 1) < 1e-6);
  }
  for (const clip of model.animations) {
    const lids = clip.channels.find(
      (c) => model.nodes[c.target.node].name === 'Blink',
    );
    assert.equal(clip.samplers[lids.sampler].interpolation, 'STEP');
    const elbow = clip.channels.find(
      (c) => model.nodes[c.target.node].name === 'Elbow',
    );
    assert.ok(model.accessors[clip.samplers[elbow.sampler].input].count > 18);
    assert.ok(
      clip.channels.some(
        (c) =>
          c.target.path === 'rotation' &&
          model.nodes[c.target.node].name === 'Sleeve joint',
      ),
    );
    for (const [index, sampler] of clip.samplers.entries()) {
      const input = model.accessors[sampler.input],
        output = model.accessors[sampler.output];
      const channel = clip.channels.find(c => c.sampler === index);
      assert.equal(output.count, input.count * (channel.target.path === 'weights' ? open.targets.length : 1));
      assert.ok(input.max[0] > 0);
    }
  }
  for (const view of model.bufferViews)
    assert.ok(view.byteOffset + view.byteLength <= model.buffers[0].byteLength);
});

test('each chat keeps its own order of idle gestures and alternates notice performances', () => {
  const source = readFileSync(
    new URL('../client/model.js', import.meta.url),
    'utf8',
  );
  const [choose, notice] = vm.runInNewContext(source + '\n[whaleSessionMotion, whaleNoticeMotion]');
  const sessions = Array.from({ length: 64 }, (_, i) => 'session-' + i);
  const seen = new Set();
  for (const id of sessions) {
    const motion = choose(id);
    assert.deepEqual(motion, choose(id));
    assert.equal(motion.idle.length, 10);
    assert.equal(new Set(motion.idle).size, 10);
    seen.add(motion.idle.join('/'));
  }
  assert.ok(seen.size >= 8);
  const clips = new Map([['bubble.replay', []], ['bubble.replay.alt', []]]);
  const event = { style: 'bubble', kind: 'replay' };
  for (const id of sessions) {
    const results = [0, 1].map((count) => notice({ clips }, choose(id), event, count));
    assert.deepEqual(results.sort(), [...clips.keys()]);
  }
});

test('facial animation interpolates independent weights and applies all three axes', () => {
  const source = readFileSync(new URL('../client/model.js', import.meta.url), 'utf8');
  const [sample, morph] = vm.runInNewContext(source + '\n[whaleSample, whaleMorph]');
  const track = { times: [0, 1], values: [1, 0, 0, 0.5], path: 'weights', interpolation: 'LINEAR' };
  const weights = sample(track, 0.5);
  assert.deepEqual([...weights], [0.5, 0.25]);
  const mesh = { positions: [1, 2, 3], morphs: [[4, 2, 0], [0, -4, 8]] };
  assert.deepEqual([...morph(mesh, weights, new Float32Array(3))], [3, 2, 5]);
  assert.deepEqual([...sample({ ...track, values: [1, 0] }, 0.5)], [0.5]);
});

test('the animated knuckles continue each forearm and each shoe has a knee and ankle', () => {
  const file = readFileSync(new URL('../assets/model/xixi.glb', import.meta.url));
  const jsonEnd = 20 + file.readUInt32LE(12);
  const model = JSON.parse(file.toString('utf8', 20, jsonEnd));
  const nodes = model.nodes;
  const unit = (v) => v.map(x => x / Math.hypot(...v));
  const cross = ([a,b,c], [x,y,z]) => [b*z-c*y, c*x-a*z, a*y-b*x];
  const palms = nodes.flatMap((n,i) => n.name === 'Palm' ? [i] : []);
  assert.equal(palms.length, 2);
  for (const id of palms) {
    const palm = nodes[id], children = palm.children.map(i => nodes[i]);
    const fingers = children.filter(n => /^Finger [1-4] -?1$/.test(n.name));
    assert.equal(fingers.length, 4);
    const knuckles = unit([0,1,2].map(axis => fingers.reduce((v,n) => v+n.translation[axis], 0)));
    const forearm = unit(palm.translation);
    for (const clip of model.animations) {
      const track = clip.channels.find(ch => ch.target.node === id && ch.target.path === 'rotation');
      const keys = model.accessors[clip.samplers[track.sampler].output];
      const start = jsonEnd + 8 + model.bufferViews[keys.bufferView].byteOffset;
      for (let i=0; i<keys.count; i++) {
        const q = [0,1,2,3].map(j => file.readFloatLE(start+(4*i+j)*4));
        const t = cross(q, knuckles), u = cross(q, t);
        const direction = knuckles.map((v,j) => v+2*(q[3]*t[j]+u[j]));
        const dot = direction.reduce((v,x,j) => v+x*forearm[j], 0);
        assert.ok(dot > Math.cos(Math.PI/4), clip.name+' bends the wrist past 45 degrees');
      }
    }
  }
  const hips = nodes.filter(n => n.name === 'Boot joint');
  assert.equal(hips.length, 2);
  for (const hip of hips) {
    const knee = hip.children.map(i => nodes[i]).find(n => n.name === 'Knee');
    assert.ok(knee?.children.some(i => nodes[i].name === 'Ankle'));
  }
});
