'use strict';
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ROOT = __dirname;
const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const read = (p, io = fs) => { try { return io.readFileSync(p, 'utf8').trim(); } catch { return null; } };
const number = v => v && /^-?\d+$/.test(v) ? Number(v) : null;
const unescapeMount = s => s.replace(/\\(\d{3})/g, (_, n) => String.fromCharCode(parseInt(n, 8)));
function parseMountInfo(text) {
  return text.split(/\n/).filter(Boolean).map(line => {
    const [left, right] = line.split(' - ');
    if (!right) return null;
    const a = left.split(' '), b = right.split(' ');
    return { root: unescapeMount(a[3]), mountpoint: unescapeMount(a[4]), fsType: b[0], source: b[1], options: (a[5] + ',' + (b[2] || '')).split(',') };
  }).filter(Boolean);
}
function parseMembership(text) {
  return text.split(/\n/).map(line => {
    const parts = line.split(':');
    return parts.length === 3 ? { hierarchy: parts[0], controllers: parts[1] ? parts[1].split(',') : [], path: parts[2] || '/' } : null;
  }).filter(Boolean);
}
function under(child, parent) { return child === parent || parent === '/' || child.startsWith(parent.replace(/\/$/, '') + '/'); }
function resolveCgroupFile(fileName, kind, options = {}) {
  const io = options.fs || fs, procCgroup = options.procCgroup || '/proc/self/cgroup', mountInfo = options.mountInfo || '/proc/self/mountinfo', sysRoot = options.sysRoot || '/sys/fs/cgroup';
  const memberships = parseMembership(read(procCgroup, io) || ''), mounts = parseMountInfo(read(mountInfo, io) || '');
  const v2 = memberships.find(m => m.hierarchy === '0' && !m.controllers.length);
  let candidates = [];
  if (v2) {
    for (const mount of mounts.filter(m => m.fsType === 'cgroup2')) {
      if (under(v2.path, mount.root)) candidates.push(path.join(mount.mountpoint, path.relative(mount.root, v2.path), fileName));
      // Namespace-relative membership and subtree mounts are common in containers.
      candidates.push(path.join(mount.mountpoint, v2.path.replace(/^\/+/, ''), fileName));
      if (v2.path === '/' || v2.path === mount.root) candidates.push(path.join(mount.mountpoint, fileName));
    }
    candidates.push(path.join(sysRoot, v2.path.replace(/^\/+/, ''), fileName));
    if (v2.path === '/') candidates.push(path.join(sysRoot, fileName));
  } else {
    const controllers = kind === 'cpu' ? ['cpu'] : ['memory'];
    for (const member of memberships.filter(m => controllers.some(c => m.controllers.includes(c)))) {
      for (const mount of mounts.filter(m => m.fsType === 'cgroup' && controllers.some(c => m.options.includes(c) || m.source.split(',').includes(c)))) {
        if (under(member.path, mount.root)) candidates.push(path.join(mount.mountpoint, path.relative(mount.root, member.path), fileName));
        candidates.push(path.join(mount.mountpoint, member.path.replace(/^\/+/, ''), fileName));
        if (member.path === '/' || member.path === mount.root) candidates.push(path.join(mount.mountpoint, fileName));
      }
      candidates.push(path.join(sysRoot, controllers[0], member.path.replace(/^\/+/, ''), fileName));
      if (member.path === '/') candidates.push(path.join(sysRoot, controllers[0], fileName));
    }
  }
  const seen = new Set();
  for (const candidate of candidates) if (!seen.has(candidate)) { seen.add(candidate); try { if (io.existsSync(candidate)) return candidate; } catch {} }
  return null;
}
function limits(options = {}) {
  const io = options.fs || fs, members = parseMembership(read(options.procCgroup || '/proc/self/cgroup', io) || ''), mounts = parseMountInfo(read(options.mountInfo || '/proc/self/mountinfo', io) || '');
  const v2 = members.some(m => m.hierarchy === '0' && !m.controllers.length && mounts.some(x => x.fsType === 'cgroup2'));
  const hasV1 = members.some(m => m.controllers.length) && mounts.some(x => x.fsType === 'cgroup');
  const cgroupVersion = v2 ? 'v2' : hasV1 ? 'v1' : 'unavailable';
  let cpuQuota = null, cpuPeriod = null, memoryLimit = null, memoryCurrent = null;
  const get = (kind, name) => { const p = resolveCgroupFile(name, kind, options); return p ? read(p, io) : null; };
  if (v2) {
    const cpu = get('cpu', 'cpu.max');
    if (cpu) { const [q, p] = cpu.split(/\s+/); cpuQuota = q === 'max' ? 'unlimited' : number(q); cpuPeriod = number(p); }
    const ml = get('memory', 'memory.max'); memoryLimit = ml === 'max' ? 'unlimited' : number(ml);
    memoryCurrent = number(get('memory', 'memory.current'));
  } else if (hasV1) {
    cpuQuota = number(get('cpu', 'cpu.cfs_quota_us')); cpuPeriod = number(get('cpu', 'cpu.cfs_period_us'));
    if (cpuQuota === -1) cpuQuota = 'unlimited';
    memoryLimit = number(get('memory', 'memory.limit_in_bytes')); memoryCurrent = number(get('memory', 'memory.usage_in_bytes'));
    if (memoryLimit !== null && memoryLimit > 2 ** 60) memoryLimit = 'unlimited';
  }
  const cpuCores = typeof cpuQuota === 'number' && cpuQuota > 0 && cpuPeriod > 0 ? Math.round(cpuQuota / cpuPeriod * 100) / 100 : null;
  return { cgroupVersion, cpu: { quota_microseconds: cpuQuota, period_microseconds: cpuPeriod, effective_cores_from_quota: cpuCores }, memory: { limit_bytes: memoryLimit, current_bytes: memoryCurrent } };
}
function safeStatfs(p) { try { const s = fs.statfsSync(p); return { capacity_bytes: s.blocks * s.bsize, free_bytes: s.bavail * s.bsize }; } catch { return { capacity_bytes: null, free_bytes: null }; } }
function metrics() {
  const c = limits();
  return { cgroup_version: c.cgroupVersion, cpu: c.cpu, memory: c.memory,
    disk: safeStatfs('/'), platform: { os: os.type(), platform: os.platform(), architecture: os.arch(), runtime: `Node.js ${process.versions.node}`, host_logical_cpus: os.cpus().length },
    notes: { host_logical_cpus: '主机暴露给进程的逻辑 CPU 数，不代表容器配额。', disk: '根文件系统 statfs；可能是宿主机/卷视图，不等于容器独占空间。', cgroup_limits: 'CPU 与内存值为进程所在直接控制组的限制；父级控制组可能施加更严格约束，因此不一定代表最终有效上限。', unavailable: 'null 表示当前环境不可读取。unlimited 表示控制组未设置有限上限。' } };
}
const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8' };
const server = http.createServer((req,res) => {
  const url = new URL(req.url, 'http://localhost'); res.setHeader('X-Content-Type-Options','nosniff');
  if (url.pathname === '/api/config') { res.writeHead(200, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); return res.end(JSON.stringify(metrics())); }
  const routes = { '/': 'index.html', '/index.html': 'index.html', '/config': 'config.html', '/config.html': 'config.html' }, target = Object.hasOwn(routes, url.pathname) ? routes[url.pathname] : null;
  if (!target) { res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); return res.end('Not found'); }
  const file = path.join(ROOT, target);
  fs.readFile(file, (err, data) => { if(err) { res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'}); return res.end('Not found'); } res.writeHead(200, {'Content-Type': types[path.extname(file)] || 'application/octet-stream','Cache-Control':'no-cache'}); res.end(data); });
});
if (require.main === module) server.listen(PORT, '0.0.0.0', () => console.log(`Arcade listening on 0.0.0.0:${PORT}`));
module.exports = { parseMountInfo, parseMembership, resolveCgroupFile, limits, metrics, server };
