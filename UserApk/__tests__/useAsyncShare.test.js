import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { useAsync, dropCache } from '../src/hooks/useAsync';

let hooks;
function Probe({ k, fn }) {
  hooks[k] = useAsync('shared:key', fn);
  return null;
}
const flush = () => ReactTestRenderer.act(async () => { await new Promise(r => setTimeout(r, 20)); });

describe('useAsync: screens asking for the same key share one request', () => {
  beforeEach(() => { hooks = {}; dropCache(); });

  test('two mounted screens, one key: one request on mount, and one on a reload (not one each)', async () => {
    const fn = jest.fn(async () => ({ n: fn.mock.calls.length }));
    let tree;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<><Probe k="a" fn={fn} /><Probe k="b" fn={fn} /></>);
    });
    await flush();
    expect(fn).toHaveBeenCalledTimes(1);
    expect(hooks.a.data).toBe(hooks.b.data);
    await ReactTestRenderer.act(async () => { await Promise.all([hooks.a.reload(), hooks.b.reload()]); });
    expect(fn).toHaveBeenCalledTimes(2);
    tree.unmount();
  });

  test('a fresh cached answer already on screen does not re-render the screen again', async () => {
    const fn = jest.fn(async () => ({ ok: true }));
    let renders = 0;
    function Counter() { useAsync('shared:key', fn); renders += 1; return null; }
    await ReactTestRenderer.act(async () => { ReactTestRenderer.create(<Counter />); });
    await flush();
    const settled = renders;
    await flush();
    expect(renders).toBe(settled);
  });
});
