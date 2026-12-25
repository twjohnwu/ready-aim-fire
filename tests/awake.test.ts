import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAwake } from '../src/ui/awake';
import { fakeWakeLock } from './fakewake';

const settle = () => new Promise((done) => setTimeout(done, 0));

let page: EventTarget & { hidden: boolean };
let wake: ReturnType<typeof fakeWakeLock>;

function hide(on: boolean): void {
  page.hidden = on;
  if (on) wake.lose();
  page.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  page = Object.assign(new EventTarget(), { hidden: false });
  wake = fakeWakeLock();
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { wakeLock: wake.api });
});
afterEach(() => void vi.unstubAllGlobals());

describe('keeping the screen awake', () => {
  it('takes one lock however often it is asked, and gives it back', async () => {
    const awake = createAwake();
    awake.hold();
    awake.hold();
    await settle();
    awake.hold();
    await settle();
    expect([wake.locks.length, wake.held()]).toEqual([1, 1]);
    awake.release();
    awake.release();
    expect(wake.held()).toBe(0);
  });

  it('gives back a lock that arrives after it is no longer wanted', async () => {
    const awake = createAwake();
    awake.hold();
    awake.release();
    await settle();
    expect([wake.locks.length, wake.held()]).toEqual([1, 0]);
    awake.hold();
    awake.release();
    awake.hold(); // wanted again before the first answer
    await settle();
    expect([wake.held(), wake.most()]).toEqual([1, 1]);
  });

  it('asks again when a hidden page is shown, only while wanted', async () => {
    const awake = createAwake();
    awake.hold();
    await settle();
    hide(true);
    await settle();
    expect(wake.locks.length).toBe(1);
    hide(false);
    await settle();
    expect([wake.locks.length, wake.held()]).toEqual([2, 1]);
    awake.release();
    hide(true);
    hide(false);
    await settle();
    expect([wake.locks.length, wake.held(), wake.most()]).toEqual([2, 0, 1]);
  });

  it('waits for the page to be shown when held while it is hidden', async () => {
    page.hidden = true;
    createAwake().hold();
    await settle();
    expect(wake.locks.length).toBe(0);
    hide(false);
    await settle();
    expect(wake.held()).toBe(1);
  });

  it('asks once more when the page came back during a request that was then refused', async () => {
    let refuse!: (error: Error) => void;
    const request = vi.fn(wake.api.request).mockImplementationOnce(() => new Promise((_, no) => (refuse = no)));
    vi.stubGlobal('navigator', { wakeLock: { request } });
    createAwake().hold();
    hide(true);
    hide(false);
    refuse(new Error('NotAllowedError'));
    await settle();
    expect([request.mock.calls.length, wake.held()]).toEqual([2, 1]);
  });

  it.each([
    ['without the API', {}],
    ['when the browser refuses', { wakeLock: { request: () => Promise.reject(new Error('NotAllowedError')) } }],
    ['when the request throws', { wakeLock: { request: () => { throw new Error('no'); } } }],
  ])('does nothing %s', async (_, navigator) => {
    vi.stubGlobal('navigator', navigator);
    const awake = createAwake();
    expect(() => awake.hold()).not.toThrow();
    await settle();
    hide(true);
    hide(false);
    await settle();
    expect(() => awake.release()).not.toThrow();
  });
});
