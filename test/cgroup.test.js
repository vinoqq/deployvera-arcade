'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { limits, resolveCgroupFile } = require('../server');
function fixture(proc, mount, mountinfo, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arcade-cgroup-'));
  const put = (rel, text) => { const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
  put('proc/cgroup', proc); put('proc/mountinfo', mountinfo.replace(/\/tmp\//g, `${dir}/tmp/`));
  for (const [rel, value] of Object.entries(files)) put(rel, value);
  return { options: { procCgroup: path.join(dir, 'proc/cgroup'), mountInfo: path.join(dir, 'proc/mountinfo'), sysRoot: path.join(dir, 'sys/fs/cgroup') }, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
test('v2 resolves process membership under a cgroup2 mount and returns direct limits', t => {
  const f = fixture('0::/manus.slice/manus-cloud-control.service\n', '', '31 20 0:27 / /tmp/cg rw,nosuid,nodev - cgroup2 cgroup rw\n', {
    'tmp/cg/manus.slice/manus-cloud-control.service/cpu.max': '150000 100000',
    'tmp/cg/manus.slice/manus-cloud-control.service/memory.max': '536870912',
    'tmp/cg/manus.slice/manus-cloud-control.service/memory.current': '1234'
  }); t.after(f.cleanup);
  assert.deepEqual(limits(f.options), { cgroupVersion:'v2', cpu:{quota_microseconds:150000,period_microseconds:100000,effective_cores_from_quota:1.5}, memory:{limit_bytes:536870912,current_bytes:1234} });
});
test('v2 subtree mount handles namespace-relative root membership', t => {
  const f = fixture('0::/\n', '', '32 20 0:27 /tenant/a /tmp/subtree rw - cgroup2 cgroup rw\n', {
    'tmp/subtree/cpu.max':'max 100000', 'tmp/subtree/memory.max':'max', 'tmp/subtree/memory.current':'77'
  }); t.after(f.cleanup);
  assert.equal(resolveCgroupFile('memory.max', 'memory', f.options), path.join(path.dirname(f.options.mountInfo), '..', 'tmp', 'subtree', 'memory.max'));
  const result = limits(f.options);
  assert.equal(result.cgroupVersion, 'v2'); assert.equal(result.cpu.quota_microseconds, 'unlimited');
  assert.equal(result.memory.limit_bytes, 'unlimited'); assert.equal(result.memory.current_bytes, 77);
});
test('v1 maps separate cpu and memory controller mounts to process cgroup paths', t => {
  const f = fixture('2:cpu,cpuacct:/docker/abc\n3:memory:/docker/abc\n', '',
    '40 20 0:30 / /tmp/cpu rw,relatime - cgroup cgroup rw,cpu,cpuacct\n41 20 0:31 / /tmp/mem rw,relatime - cgroup cgroup rw,memory\n', {
      'tmp/cpu/docker/abc/cpu.cfs_quota_us':'250000', 'tmp/cpu/docker/abc/cpu.cfs_period_us':'100000',
      'tmp/mem/docker/abc/memory.limit_in_bytes':'268435456', 'tmp/mem/docker/abc/memory.usage_in_bytes':'4096'
    }); t.after(f.cleanup);
  const result = limits(f.options);
  assert.equal(result.cgroupVersion, 'v1'); assert.equal(result.cpu.effective_cores_from_quota, 2.5);
  assert.equal(result.memory.limit_bytes, 268435456); assert.equal(result.memory.current_bytes, 4096);
});
test('v1 mount root strips the mounted subtree prefix', t => {
  const f = fixture('2:cpu:/tenant/job\n', '', '50 20 0:30 /tenant /tmp/cpu rw - cgroup cgroup rw,cpu\n', {
    'tmp/cpu/job/cpu.cfs_quota_us':'-1', 'tmp/cpu/job/cpu.cfs_period_us':'100000'
  }); t.after(f.cleanup);
  assert.equal(resolveCgroupFile('cpu.cfs_quota_us', 'cpu', f.options), path.join(path.dirname(f.options.mountInfo), '..', 'tmp', 'cpu', 'job', 'cpu.cfs_quota_us'));
  assert.equal(limits(f.options).cpu.quota_microseconds, 'unlimited');
});
test('missing process cgroup does not mistake ancestor values for direct limits', t => {
  const f = fixture('0::/parent/missing\n', '', '31 20 0:27 / /tmp/cg rw - cgroup2 cgroup rw\n', {
    'tmp/cg/cpu.max':'25000 100000', 'tmp/cg/memory.max':'max', 'tmp/cg/memory.current':'100'
  }); t.after(f.cleanup);
  const result = limits(f.options);
  assert.equal(result.cpu.quota_microseconds, null); assert.equal(result.memory.limit_bytes, null); assert.equal(result.memory.current_bytes, null);
});
