// Reader for the indexed triangle meshes and joint clips in our local GLB.
function readWhaleModel(base64) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  const length = header.getUint32(12, true);
  const gltf = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + length)),
  );
  const start = 28 + length;
  const arrays = gltf.accessors.map((a) => {
    const view = gltf.bufferViews[a.bufferView];
    const ArrayType = a.componentType === 5126 ? Float32Array : Uint16Array;
    return new ArrayType(
      bytes.buffer,
      start + view.byteOffset,
      view.byteLength / ArrayType.BYTES_PER_ELEMENT,
    );
  });
  const meshes = gltf.meshes.map(({ primitives: [p], weights }) => ({
    positions: arrays[p.attributes.POSITION],
    bounds: gltf.accessors[p.attributes.POSITION],
    normals: arrays[p.attributes.NORMAL],
    indices: arrays[p.indices],
    uv: arrays[p.attributes.TEXCOORD_0],
    joints: arrays[p.attributes.JOINTS_0],
    weights: arrays[p.attributes.WEIGHTS_0],
    morphs: (p.targets ?? []).map((target) => arrays[target.POSITION]),
    defaultWeights: weights ?? [],
    color: gltf.materials[p.material].pbrMetallicRoughness.baseColorFactor
      .slice(0, 3)
      .map((v) =>
        v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055,
      ),
  }));
  const clips = new Map(
    gltf.animations.map((a) => [
      a.name,
      a.channels.map((c) => {
        const s = a.samplers[c.sampler];
        return {
          ...c.target,
          interpolation: s.interpolation,
          times: arrays[s.input],
          values: arrays[s.output],
        };
      }),
    ]),
  );
  const image = gltf.images[0],
    view = gltf.bufferViews[image.bufferView];
  const jpeg = bytes.subarray(
    start + view.byteOffset,
    start + view.byteOffset + view.byteLength,
  );
  const skins = gltf.skins.map((s) => ({
    joints: s.joints,
    inverse: s.joints.map((_, i) => arrays[s.inverseBindMatrices].subarray(i * 16, i * 16 + 16)),
  }));
  const model = { nodes: gltf.nodes, meshes, clips, skins, atlas: null };
  model.ready = createImageBitmap(
    new Blob([jpeg], { type: image.mimeType }),
  ).then((bitmap) => {
    model.atlas = bitmap;
  });
  return model;
}

// Column-major affine transforms. glTF stores joint rotations as unit quaternions.
function whaleTransform(t, q, s, out) {
  const [x, y, z, w] = q;
  out.set([
    (1 - 2 * y * y - 2 * z * z) * s[0],
    (2 * x * y + 2 * w * z) * s[0],
    (2 * x * z - 2 * w * y) * s[0],
    0,
    (2 * x * y - 2 * w * z) * s[1],
    (1 - 2 * x * x - 2 * z * z) * s[1],
    (2 * y * z + 2 * w * x) * s[1],
    0,
    (2 * x * z + 2 * w * y) * s[2],
    (2 * y * z - 2 * w * x) * s[2],
    (1 - 2 * x * x - 2 * y * y) * s[2],
    0,
    t[0],
    t[1],
    t[2],
    1,
  ]);
  return out;
}
function whaleMultiply(a, b, out) {
  for (let col = 0; col < 16; col += 4) {
    for (let row = 0; row < 4; row++)
      out[col + row] =
        a[row] * b[col] +
        a[4 + row] * b[col + 1] +
        a[8 + row] * b[col + 2] +
        a[12 + row] * b[col + 3];
  }
}
function whaleCamera(aspect) {
  const yaw = -0.075,
    pitch = 0.035,
    c = Math.cos(yaw),
    s = Math.sin(yaw),
    h = Math.cos(pitch),
    v = Math.sin(pitch);
  const sy = 0.794,
    sx = sy / aspect;
  return new Float32Array([
    sx * c,
    sy * s * v,
    s / 4,
    0,
    0,
    sy * h,
    -v / 4,
    0,
    sx * s,
    -sy * c * v,
    -c / 4,
    0,
    0,
    -sy * 1.18,
    0,
    1,
  ]);
}
function whaleNormal(m) {
  // Our rig has orthogonal, nonuniformly scaled mesh axes.
  const out = new Float32Array(9);
  for (let axis = 0; axis < 3; axis++) {
    const i = axis * 4,
      n = m[i] ** 2 + m[i + 1] ** 2 + m[i + 2] ** 2 || 1;
    for (let k = 0; k < 3; k++) out[axis * 3 + k] = m[i + k] / n;
  }
  return out;
}

function gpuWhale(canvas, model, output) {
  const gl = canvas.getContext('webgl', {
    alpha: true,
    antialias: true,
    premultipliedAlpha: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;
  const program = gl.createProgram(),
    shaders = [];
  function shader(type, text) {
    const s = gl.createShader(type);
    shaders.push(s);
    gl.shaderSource(s, text);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(program, s);
  }
  const buffers = new Map();
  const texture = gl.createTexture();
  let loaded = false;
  const dispose = () => {
    for (const b of buffers.values()) gl.deleteBuffer(b);
    for (const s of shaders) gl.deleteShader(s);
    gl.deleteProgram(program);
    gl.deleteTexture(texture);
    if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  try {
    shader(
      gl.VERTEX_SHADER,
      `attribute vec3 position, normal; attribute vec2 uv; varying vec2 texCoord; uniform mat4 mvp; uniform mat3 normalMatrix; varying vec3 n;
      void main(){texCoord=uv;n=normalMatrix*normal;gl_Position=mvp*vec4(position,1.0);}`,
    );
    shader(
      gl.FRAGMENT_SHADER,
      `precision mediump float; varying vec3 n; varying vec2 texCoord; uniform vec3 color; uniform sampler2D atlas; uniform float painted;
      void main(){vec3 v=normalize(n);float light=.72+.27*max(dot(v,vec3(-.42,.68,.60)),0.)+.09*max(v.z,0.);
      float shine=pow(max(dot(v,vec3(-.20,.37,.90)),0.),20.)*.055;
      vec3 porcelain=texture2D(atlas,texCoord).rgb*(.76+.24*light)+.15*shine;
      gl_FragColor=vec4(mix(color*light+vec3(shine),porcelain,painted),1.);}`,
    );
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const position = gl.getAttribLocation(program, 'position'),
      normal = gl.getAttribLocation(program, 'normal'),
      uv = gl.getAttribLocation(program, 'uv');
    const painted = gl.getUniformLocation(program, 'painted');
    gl.enableVertexAttribArray(position);
    gl.enableVertexAttribArray(normal);
    const mvp = gl.getUniformLocation(program, 'mvp'),
      nm = gl.getUniformLocation(program, 'normalMatrix'),
      color = gl.getUniformLocation(program, 'color');
    function bind(data, target, dynamic = false) {
      let buffer = buffers.get(data);
      if (!buffer) {
        buffer = gl.createBuffer();
        buffers.set(data, buffer);
        gl.bindBuffer(target, buffer);
        gl.bufferData(target, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      } else {
        gl.bindBuffer(target, buffer);
        if (dynamic) gl.bufferSubData(target, 0, data);
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      1,
      1,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([240, 235, 224, 255]),
    );
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    return {
      begin() {
        if (canvas.width !== output.canvas.width || canvas.height !== output.canvas.height) {
          canvas.width = output.canvas.width;
          canvas.height = output.canvas.height;
        }
        if (!loaded && model.atlas) {
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            model.atlas,
          );
          loaded = true;
        }
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      },
      draw(index, matrix, world, shape) {
        const m = model.meshes[index];
        bind((shape ?? m).positions, gl.ARRAY_BUFFER, !!shape);
        gl.vertexAttribPointer(position, 3, gl.FLOAT, false, 0, 0);
        bind(
          (shape ?? m).normals,
          gl.ARRAY_BUFFER,
          !!shape && shape.normals !== m.normals,
        );
        gl.vertexAttribPointer(normal, 3, gl.FLOAT, false, 0, 0);
        gl.uniform1f(painted, m.uv ? 1 : 0);
        if (m.uv) {
          gl.enableVertexAttribArray(uv);
          bind(m.uv, gl.ARRAY_BUFFER);
          gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 0, 0);
        } else gl.disableVertexAttribArray(uv);
        bind(m.indices, gl.ELEMENT_ARRAY_BUFFER);
        gl.uniformMatrix4fv(mvp, false, matrix);
        gl.uniformMatrix3fv(nm, false, whaleNormal(world));
        gl.uniform3fv(color, m.color);
        gl.drawElements(gl.TRIANGLES, m.indices.length, gl.UNSIGNED_SHORT, 0);
      },
      end() {
        output.clearRect(0, 0, canvas.width, canvas.height);
        output.drawImage(canvas, 0, 0);
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

// DSH can run with WebGL disabled. Rasterize the same geometry and joint poses with a depth buffer.
function softwareWhale(canvas, model) {
  const ctx = canvas.getContext('2d');
  let frame, depth;
  const vertexCount = Math.max(
    ...model.meshes.map((m) => m.positions.length / 3),
  );
  const vx = new Float32Array(vertexCount),
    vy = vx.slice(),
    vz = vx.slice(),
    lights = vx.slice();
  return {
    begin() {
      const w = canvas.width,
        h = canvas.height;
      if (frame?.width !== w || frame?.height !== h) {
        frame = ctx.createImageData(w, h);
        depth = new Float32Array(w * h);
      }
      if (model.atlas && !model.pixels) {
        const image = new OffscreenCanvas(
          model.atlas.width,
          model.atlas.height,
        );
        const paint = image.getContext('2d');
        paint.drawImage(model.atlas, 0, 0);
        model.pixels = paint.getImageData(0, 0, image.width, image.height);
      }
      frame.data.fill(0);
      depth.fill(Infinity);
    },
    draw(index, matrix, world, shape) {
      const mesh = model.meshes[index],
        { positions, normals } = shape ?? mesh,
        { color, indices, uv } = mesh,
        n = whaleNormal(world);
      const { width: w, height: h, data } = frame;
      for (let i = 0; i < positions.length; i += 3) {
        const j = i / 3,
          x = positions[i],
          y = positions[i + 1],
          z = positions[i + 2];
        vx[j] =
          (1 + x * matrix[0] + y * matrix[4] + z * matrix[8] + matrix[12]) *
          w *
          0.5;
        vy[j] =
          (1 - x * matrix[1] - y * matrix[5] - z * matrix[9] - matrix[13]) *
          h *
          0.5;
        vz[j] = x * matrix[2] + y * matrix[6] + z * matrix[10] + matrix[14];
        const a = normals[i],
          b = normals[i + 1],
          c = normals[i + 2];
        const nx = n[0] * a + n[3] * b + n[6] * c,
          ny = n[1] * a + n[4] * b + n[7] * c,
          nz = n[2] * a + n[5] * b + n[8] * c;
        const length = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        lights[j] =
          0.72 +
          0.27 * Math.max(0, (-0.42 * nx + 0.68 * ny + 0.6 * nz) / length) +
          0.09 * Math.max(0, nz / length);
      }
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i],
          b = indices[i + 1],
          c = indices[i + 2];
        const ax = vx[a],
          ay = vy[a],
          bx = vx[b] - ax,
          by = vy[b] - ay,
          cx = vx[c] - ax,
          cy = vy[c] - ay;
        const det = bx * cy - by * cx;
        if (Math.abs(det) < 0.001) continue;
        const left = Math.max(0, Math.ceil(Math.min(ax, vx[b], vx[c]) - 0.5)),
          right = Math.min(w - 1, Math.floor(Math.max(ax, vx[b], vx[c]) - 0.5));
        const top = Math.max(0, Math.ceil(Math.min(ay, vy[b], vy[c]) - 0.5)),
          bottom = Math.min(
            h - 1,
            Math.floor(Math.max(ay, vy[b], vy[c]) - 0.5),
          );
        for (let y = top; y <= bottom; y++) {
          for (let x = left; x <= right; x++) {
            const dx = x + 0.5 - ax,
              dy = y + 0.5 - ay,
              u = (dx * cy - dy * cx) / det,
              v = (bx * dy - by * dx) / det;
            if (u < 0 || v < 0 || u + v > 1) continue;
            const pos = y * w + x,
              z = vz[a] + u * (vz[b] - vz[a]) + v * (vz[c] - vz[a]);
            if (z >= depth[pos]) continue;
            depth[pos] = z;
            const k =
              255 *
              (lights[a] +
                u * (lights[b] - lights[a]) +
                v * (lights[c] - lights[a]));
            if (uv && model.pixels) {
              const tex = model.pixels;
              const tx =
                (uv[a * 2] +
                  u * (uv[b * 2] - uv[a * 2]) +
                  v * (uv[c * 2] - uv[a * 2])) *
                tex.width;
              const ty =
                (uv[a * 2 + 1] +
                  u * (uv[b * 2 + 1] - uv[a * 2 + 1]) +
                  v * (uv[c * 2 + 1] - uv[a * 2 + 1])) *
                tex.height;
              const pixel = 4 * (Math.floor(ty) * tex.width + Math.floor(tx)),
                shade = 0.76 + (0.24 * k) / 255;
              data[pos * 4] = tex.data[pixel] * shade;
              data[pos * 4 + 1] = tex.data[pixel + 1] * shade;
              data[pos * 4 + 2] = tex.data[pixel + 2] * shade;
            } else {
              data[pos * 4] = color[0] * k;
              data[pos * 4 + 1] = color[1] * k;
              data[pos * 4 + 2] = color[2] * k;
            }
            data[pos * 4 + 3] = 255;
          }
        }
      }
    },
    end() {
      ctx.putImageData(frame, 0, 0);
    },
    dispose() {},
  };
}

function whaleMorph(mesh, weights, output) {
  output.set(mesh.positions);
  for (let j = 0; j < mesh.morphs.length; j++) {
    const weight = weights[j] ?? 0;
    if (!weight) continue;
    const delta = mesh.morphs[j];
    for (let i = 0; i < output.length; i++) output[i] += delta[i] * weight;
  }
  return output;
}

// Apply the exported armature in world space for both renderers.
function whaleDeform(mesh, positions, matrices, output) {
  const { normals, weights, joints } = mesh;
  for (let i = 0, j = 0; i < positions.length; i += 3, j += 4) {
    const x = positions[i], y = positions[i + 1],
      z = positions[i + 2], nx = normals[i], ny = normals[i + 1], nz = normals[i + 2];
    let px = 0, py = 0, pz = 0, rx = 0, ry = 0, rz = 0;
    for (let influence = j; influence < j + 4; influence++) {
      const w = weights[influence];
      if (!w) continue;
      const m = matrices[joints[influence]];
      px += w * (m[0] * x + m[4] * y + m[8] * z + m[12]);
      py += w * (m[1] * x + m[5] * y + m[9] * z + m[13]);
      pz += w * (m[2] * x + m[6] * y + m[10] * z + m[14]);
      rx += w * (m[0] * nx + m[4] * ny + m[8] * nz);
      ry += w * (m[1] * nx + m[5] * ny + m[9] * nz);
      rz += w * (m[2] * nx + m[6] * ny + m[10] * nz);
    }
    output.positions[i] = px;
    output.positions[i + 1] = py;
    output.positions[i + 2] = pz;
    output.normals[i] = rx;
    output.normals[i + 1] = ry;
    output.normals[i + 2] = rz;
  }
}

function whaleSessionMotion(sessionId = 'preview') {
  let seed = 2166136261;
  for (const ch of String(sessionId))
    seed = Math.imul(seed ^ ch.charCodeAt(0), 16777619) >>> 0;
  const idle = [
    'idle.peek', 'idle.fin', 'idle.toe', 'idle.tail', 'idle.bubbles',
    'idle.nap', 'idle.stretch', 'idle.shell', 'idle.compass', 'idle.twirl',
  ];
  let order = seed;
  for (let i = idle.length - 1; i > 0; i--) {
    order = (Math.imul(order, 1664525) + 1013904223) >>> 0;
    const j = (order >>> 12) % (i + 1);
    [idle[i], idle[j]] = [idle[j], idle[i]];
  }
  return {
    idle,
    seed,
    pace: 0.86 + ((seed >>> 16) & 255) / 850,
    angle: (((seed >>> 9) & 127) / 127 - 0.5) * 0.19,
    phase: ((seed >>> 24) / 256) * 0.52,
  };
}

function whaleNoticeMotion(model, character, event, count) {
  const name = event.style + '.' + event.kind;
  let hash = character.seed;
  for (const c of name) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  const alternate = name + '.alt';
  return (((hash >>> 16) + count) & 1) && model.clips.has(alternate)
    ? alternate
    : name;
}

// The compiler subdivides the eased curves. Normalized quaternion interpolation
// here samples those keys; a STEP track switches eyes without showing both faces.
function whaleSample(track, t) {
  const { times, values, path, interpolation } = track;
  let lo = 0,
    hi = times.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const u =
    t >= times[hi]
      ? 1
      : interpolation === 'STEP'
        ? 0
        : Math.max(0, (t - times[lo]) / (times[hi] - times[lo]));
  const size = values.length / times.length,
    out = [];
  const offset = lo * size,
    next = hi * size;
  // q and -q denote the same orientation.
  const sign =
    path === 'rotation' &&
    values[offset] * values[next] +
      values[offset + 1] * values[next + 1] +
      values[offset + 2] * values[next + 2] +
      values[offset + 3] * values[next + 3] <
      0
      ? -1
      : 1;
  for (let k = 0; k < size; k++)
    out[k] = values[offset + k] * (1 - u) + sign * values[next + k] * u;
  if (path === 'rotation') {
    const length = Math.hypot(...out);
    for (let k = 0; k < 4; k++) out[k] /= length;
  }
  return out;
}

function whaleEase(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function whalePulse(t, start, high, release, end) {
  return whaleEase((t - start) / (high - start)) *
    (1 - whaleEase((t - release) / (end - release)));
}

function whalePlayer(canvas, model, sessionId, surface) {
  let renderer,
    camera,
    timer = 0,
    alive = true,
    inView = true;
  const character = whaleSessionMotion(sessionId);
  const performances = new Map();
  let notice = null,
    start = performance.now(),
    restAt = start,
    transition = null;
  const pose = model.nodes.map((n) => ({ ...n, world: new Float32Array(16) }));
  const skinnedMeshes = new Map();
  const morphedMeshes = new Map();
  const skinMatrices = model.skins.map((skin) => skin.joints.map(() => new Float32Array(16)));
  for (const n of pose) {
    if (n.mesh === undefined) continue;
    const mesh = model.meshes[n.mesh];
    if (mesh.morphs.length) morphedMeshes.set(n.mesh, {
      positions: new Float32Array(mesh.positions.length), normals: mesh.normals,
    });
    if (n.skin === undefined) continue;
    skinnedMeshes.set(n.mesh, {
      positions: new Float32Array(mesh.positions.length),
      normals: new Float32Array(mesh.normals.length),
    });
  }
  const accentMotion = {
    'idle.peek': ['Hood and face', 1, 0.16],
    'idle.fin': ['Ahoge', 2, -0.24],
    'idle.toe': ['Dress and apron', 1, -0.12],
    'idle.tail': ['Whale tail', 2, 0.37],
    'idle.bubbles': ['Ahoge', 0, -0.19],
    'idle.nap': ['Hood and face', 0, 0.22],
    'idle.stretch': ['Long locks', 2, -0.11],
    'idle.shell': ['Hood and face', 2, 0.23],
    'idle.compass': ['Hood and face', 1, 0.22],
    'idle.twirl': ['Whale tail', 1, 0.34],
  }[character.idle[0]];
  const accentJoint = model.nodes.findIndex((n) => n.name === accentMotion[0]);
  const local = new Float32Array(16),
    mvp = new Float32Array(16),
    identity = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function duration(name) {
    return model.clips.get(name)[0].times.at(-1);
  }
  function render(now) {
    const width = Math.max(
      1,
      Math.round(canvas.clientWidth * Math.min(2, devicePixelRatio)),
    );
    const height = Math.max(
      1,
      Math.round(canvas.clientHeight * Math.min(2, devicePixelRatio)),
    );
    if (!camera || canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      camera = whaleCamera(width / height);
    }

    let name = notice?.name;
    if (
      notice?.audio &&
      !notice.audio.paused &&
      !notice.audio.ended &&
      notice.audio.readyState >= 2
    ) {
      start = now - notice.audio.currentTime * 1000;
    }
    let t = Math.max(0, (now - start) / 1000);
    if (name) restAt = start + duration(name) * 1000;
    if (!name || (!reduced.matches && t >= duration(name))) {
      const idleLength = duration(character.idle[0]);
      const elapsed = Math.max(0, (now - restAt) / 1000) * character.pace;
      // The idle clips share a length and meet in the same neutral pose.
      name =
        character.idle[
          reduced.matches ? 0 : Math.floor(elapsed / idleLength) % character.idle.length
        ];
      t = reduced.matches ? 1.1 : elapsed % idleLength;
    } else if (reduced.matches) t = duration(name) * 0.53;
    canvas.dataset.motion = name;
    for (let i = 0; i < pose.length; i++) {
      for (const path of ['rotation', 'translation', 'scale'])
        pose[i][path] = model.nodes[i][path];
      pose[i].weights = model.nodes[i].weights;
    }
    for (const track of model.clips.get(name))
      pose[track.node][track.path] = whaleSample(track, t);
    if (!name.startsWith('idle.')) {
      // Personal accents leave the authored hand grips and planted feet intact.
      const phase = t / duration(name);
      const strength =
        Math.sin(Math.PI * phase) ** 2 *
        Math.exp(-((phase - 0.34 - character.phase * 0.4) ** 2) / 0.028);
      const half = accentMotion[2] * strength * (0.78 + character.phase) * 0.5;
      const [x, y, z, w] = pose[accentJoint].rotation,
        axis = accentMotion[1];
      const a = axis === 0 ? Math.sin(half) : 0,
        b = axis === 1 ? Math.sin(half) : 0,
        c = axis === 2 ? Math.sin(half) : 0,
        d = Math.cos(half);
      pose[accentJoint].rotation = [
        w * a + x * d + y * c - z * b,
        w * b - x * c + y * d + z * a,
        w * c + x * b - y * a + z * d,
        w * d - x * a - y * b - z * c,
      ];
    }
    if (transition && !reduced.matches) {
      const x = Math.min(1, (now - transition.at) / 155),
        blend = x * x * (3 - 2 * x);
      for (let i = 1; i < pose.length; i++) {
        for (const path of ['rotation', 'translation', 'scale']) {
          if (
            path === 'scale' &&
            (model.nodes[i].name === 'head' || model.nodes[i].name === 'Blink')
          )
            continue;
          const from = transition.pose[i][path],
            to = pose[i][path];
          const sign =
            path === 'rotation' &&
            from.reduce((sum, v, k) => sum + v * to[k], 0) < 0
              ? -1
              : 1;
          const value = to.map(
            (v, k) => from[k] * (1 - blend) + sign * v * blend,
          );
          if (path === 'rotation') {
            const n = Math.hypot(...value);
            for (let k = 0; k < 4; k++) value[k] /= n;
          }
          pose[i][path] = value;
        }
      }
      if (x >= 1) transition = null;
    }
    // Keep the viewing angle outside clip blending. If a dive is interrupted,
    // its poses run in reverse until Xixi is back at the surface.
    const view = surface?.view?.();
    const depth = reduced.matches ? 0 : surface?.depth() ?? 0;
    const plunge = surface?.plunge?.() && depth > 0;
    const crouch = plunge ? whalePulse(depth, 0, .10, .11, .24) : 0;
    const jump = plunge ? whalePulse(depth, .12, .32, .34, .55) : 0;
    const entry = plunge ? whalePulse(depth, .28, .56, .74, .99) : 0;
    const bow = plunge ? crouch : Math.sin(Math.PI * depth) ** 1.25;
    const sink = plunge ? whaleEase((depth - .39) / .61) : whaleEase((depth - .12) / .88);
    const kick = whalePulse(depth, .35, .62, .68, .98);
    const yaw = (view?.yaw ?? 0) +
      character.angle * (0.73 + 0.27 * Math.cos(t * 2 + character.phase)) -
      .42 * (plunge ? Math.max(jump, entry) : bow);
    const pitch = (view?.pitch ?? 0) * (1 - .7 * Math.max(bow, entry)) + .92 * entry;
    const halfYaw = yaw / 2, halfPitch = pitch / 2;
    const sy = Math.sin(halfYaw), cy = Math.cos(halfYaw);
    const sp = Math.sin(halfPitch), cp = Math.cos(halfPitch);
    pose[0].rotation = [cy * sp, sy * cp, -sy * sp, cy * cp];
    // Tilt around the character's middle so the foot of the model does not
    // become the pivot for an up/down drag.
    const lift = 1.10 * Math.sin(pitch);
    pose[0].translation = [
      -Math.sin(yaw) * lift,
      1.10 * (1 - Math.cos(pitch)) + .31 * jump - .13 * bow - 2.62 * sink,
      -Math.cos(yaw) * lift - .22 * sink,
    ];
    if (depth > 0) {
      for (const n of pose) {
        const angle = n.name === 'Breathing' ? .30 * bow + .19 * entry :
          n.name === 'Hood and face' ? .21 * bow + .18 * entry - .13 * kick :
          n.name === 'Whale tail' ? -.34 * bow - .65 * kick - .20 * jump :
          n.name === 'Dress and apron' ? -.23 * kick - .13 * jump :
          n.name === 'Ahoge' ? -.31 * kick :
          n.name === 'Elbow' ? -.27 * Math.max(bow, entry) :
          n.name === 'Sleeve joint' ? .22 * bow + .45 * entry :
          n.name === 'Boot joint' ? -.30 * bow - .49 * jump - .38 * kick : 0;
        if (!angle) continue;
        const [x,y,z,w] = n.rotation, h = angle / 2, c = Math.cos(h), s = Math.sin(h);
        n.rotation = [x*c+w*s, y*c+z*s, z*c-y*s, w*c-x*s];
      }
    }
    function transform(i, parent) {
      const n = pose[i];
      n.visible = n.scale[0] !== 0 && (!parent || parent.visible);
      if (!n.visible) return;
      whaleTransform(n.translation, n.rotation, n.scale, local);
      if (parent) whaleMultiply(parent.world, local, n.world);
      else n.world.set(local);
      for (const child of n.children ?? []) transform(child, n);
    }
    for (const n of pose) n.visible = false;
    transform(0);
    // A planted turn can move the whole silhouette to the edge of the widget.
    // Project the rigid parts' local bounds and pan only as far as necessary.
    let left = 0, right = 0;
    for (const node of pose) {
      if (!node.visible || node.mesh === undefined || node.skin !== undefined) continue;
      const { min, max } = model.meshes[node.mesh].bounds;
      const m = node.world;
      let lo = camera[0] * m[12] + camera[8] * m[14], hi = lo;
      for (let axis = 0; axis < 3; axis++) {
        const weight = camera[0] * m[axis * 4] + camera[8] * m[axis * 4 + 2];
        const a = min[axis] * weight, b = max[axis] * weight;
        lo += Math.min(a, b); hi += Math.max(a, b);
      }
      left = Math.min(left, lo); right = Math.max(right, hi);
    }
    const minPan = -.96 - left, maxPan = .96 - right;
    const pan = minPan <= maxPan ? Math.max(minPan, Math.min(0, maxPan)) : (minPan + maxPan) / 2;
    camera[12] = pan * (1 - depth);
    for (const [i, skin] of model.skins.entries())
      for (let j = 0; j < skin.joints.length; j++)
        whaleMultiply(pose[skin.joints[j]].world, skin.inverse[j], skinMatrices[i][j]);
    renderer.begin();
    for (const n of pose) {
      if (!n.visible || n.mesh === undefined) continue;
      const mesh = model.meshes[n.mesh];
      const morph = morphedMeshes.get(n.mesh);
      if (morph) whaleMorph(mesh, n.weights ?? mesh.defaultWeights, morph.positions);
      if (n.skin !== undefined) {
        const shape = skinnedMeshes.get(n.mesh);
        whaleDeform(mesh, morph?.positions ?? mesh.positions, skinMatrices[n.skin], shape);
        renderer.draw(n.mesh, camera, identity, shape);
      } else {
        whaleMultiply(camera, n.world, mvp);
        renderer.draw(n.mesh, mvp, n.world, morph);
      }
    }
    renderer.end();
    surface?.painted();
  }
  function tick() {
    clearTimeout(timer);
    if (!alive || !inView || document.hidden || !renderer || !model.atlas)
      return;
    render(performance.now());
    if (!reduced.matches)
      timer = setTimeout(
        tick,
        canvas.dataset.motion?.startsWith('idle.') ? 65 : 32,
      );
  }
  // Keep WebGL off the visible canvas. A canvas already bound to WebGL cannot
  // switch to 2D after a graphics reset, even if its old context is released.
  const buffer = document.createElement('canvas');
  const useSoftware = () => {
    buffer.removeEventListener('webglcontextlost', useSoftware);
    clearTimeout(timer);
    renderer?.dispose();
    canvas.dataset.renderer = 'software';
    renderer = softwareWhale(canvas, model);
    tick();
  };
  try {
    renderer = gpuWhale(buffer, model, canvas.getContext('2d'));
  } catch { /* An allocated WebGL context can still fail shader setup. */ }
  if (renderer) {
    canvas.dataset.renderer = 'webgl';
    buffer.addEventListener('webglcontextlost', useSoftware);
    tick();
  } else useSoftware();
  model.ready.then(() => {
    if (alive) tick();
  });
  const sized = new ResizeObserver(tick);
  sized.observe(canvas);
  const visibility = new IntersectionObserver(([entry]) => {
    inView = entry.isIntersecting;
    tick();
  });
  visibility.observe(canvas);
  reduced.addEventListener('change', tick);
  document.addEventListener('visibilitychange', tick);
  return {
    refresh: tick,
    set(event) {
      const now = performance.now();
      const alreadyResting = canvas.dataset.motion?.startsWith('idle.');
      if (event || !alreadyResting) {
        transition = {
          at: now,
          pose: pose.map((n) => ({
            rotation: n.rotation,
            translation: n.translation,
            scale: n.scale,
          })),
        };
        start = now;
        if (!event) restAt = now;
      }
      if (event) {
        const key = event.style + '.' + event.kind;
        const count = performances.get(key) ?? 0;
        notice = { name: whaleNoticeMotion(model, character, event, count), audio: event.audio };
        performances.set(key, (count + 1) % 2);
      } else notice = null;
      canvas.dataset.clip = event?.kind ?? 'idle';
      tick();
    },
    dispose() {
      alive = false;
      clearTimeout(timer);
      sized.disconnect();
      visibility.disconnect();
      reduced.removeEventListener('change', tick);
      document.removeEventListener('visibilitychange', tick);
      buffer.removeEventListener('webglcontextlost', useSoftware);
      renderer?.dispose();
    },
  };
}
