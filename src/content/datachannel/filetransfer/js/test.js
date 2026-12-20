/*
 *  Copyright (c) 2015 The WebRTC project authors. All Rights Reserved.
 *
 *  Use of this source code is governed by a BSD-style license
 *  that can be found in the LICENSE file in the root of the source
 *  tree.
 */
/* eslint-env node */

'use strict';
const webdriver = require('selenium-webdriver');
const seleniumHelpers = require('../../../../../test/webdriver');

let driver;
const path = '/src/content/datachannel/filetransfer/index.html';
const url = `${process.env.BASEURL ? process.env.BASEURL : ('file://' + process.cwd())}${path}`;

describe('datachannel filetransfer', () => {
  beforeAll(async () => {
    driver = await seleniumHelpers.buildDriver();
  });
  afterAll(() => {
    return driver.quit();
  });

  beforeEach(() => {
    return driver.get(url);
  });

  it('transfers a file', async () => {
    await driver.findElement(webdriver.By.id('fileInput'))
        .sendKeys(process.cwd() + '/src/content/devices/multi/images/poster.jpg');
    await driver.wait(() => driver.findElement(webdriver.By.id('sendFile')).isEnabled());
    await driver.findElement(webdriver.By.id('sendFile')).click();

    // the remote connection gets closed when it is done.
    await driver.wait(() => driver.executeScript(() => {
      return pc2 === null; // eslint-disable-line no-undef
    }));
    await driver.wait(() => driver.findElement(webdriver.By.id('download')).isEnabled());
  });

  it('pauses on high bufferedAmount, resumes on bufferedamountlow, and preserves byte order', async () => {
    const result = await driver.executeAsyncScript((callback) => {
      const origCreateDataChannel = RTCPeerConnection.prototype.createDataChannel;
      let sendCount = 0;
      let fakeBuffered = 0;
      let thresholdSeen = null;
      let pausedAtCount = null;
      let resumedAfterEvent = false;

      RTCPeerConnection.prototype.createDataChannel = function(...args) {
        const dc = origCreateDataChannel.apply(this, args);
        Object.defineProperty(dc, 'bufferedAmount', {
          get: () => fakeBuffered,
          configurable: true,
        });
        const origSend = dc.send.bind(dc);
        dc.send = (data) => {
          sendCount++;
          fakeBuffered += data.byteLength;
          origSend(data);
          if (fakeBuffered === 256 * 1024 && pausedAtCount === null) {
            thresholdSeen = dc.bufferedAmountLowThreshold;
            setTimeout(() => {
              pausedAtCount = sendCount;
              fakeBuffered = 0;
              resumedAfterEvent = true;
              dc.dispatchEvent(new Event('bufferedamountlow'));
            }, 50);
          }
        };
        return dc;
      };

      const data = new Uint8Array(512 * 1024);
      for (let i = 0; i < data.length; i++) {
        data[i] = i & 0xff;
      }
      const dt = new DataTransfer();
      dt.items.add(new File([data], 'test_512k.bin'));
      const input = document.getElementById('fileInput');
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      document.getElementById('sendFile').click();

      const checkDone = setInterval(async () => {
        const dl = document.getElementById('download');
        if (dl.href) {
          clearInterval(checkDone);
          RTCPeerConnection.prototype.createDataChannel = origCreateDataChannel;
          const resp = await fetch(dl.href);
          const buf = new Uint8Array(await resp.arrayBuffer());
          let orderOk = buf.length === data.length;
          for (let i = 0; i < buf.length && orderOk; i += 4096) {
            if (buf[i] !== (i & 0xff)) {
              orderOk = false;
            }
          }
          callback({sendCount, thresholdSeen, pausedAtCount, resumedAfterEvent, orderOk});
        }
      }, 20);
    });

    expect(result.thresholdSeen).toBe(64 * 1024);
    expect(result.pausedAtCount).toBe(16); // Stopped at 256 KiB (16 * 16 KiB)
    expect(result.resumedAfterEvent).toBe(true);
    expect(result.sendCount).toBe(32); // 512 KiB / 16 KiB = 32 chunks, no duplicates
    expect(result.orderOk).toBe(true);
  });

  it('aborts after partial receive, cleans up state, and transfers a new file without corruption', async () => {
    const result = await driver.executeAsyncScript((callback) => {
      const origCreateDataChannel = RTCPeerConnection.prototype.createDataChannel;
      let capturedDc = null;
      let sendCount = 0;

      RTCPeerConnection.prototype.createDataChannel = function(...args) {
        const dc = origCreateDataChannel.apply(this, args);
        capturedDc = dc;
        Object.defineProperty(dc, 'bufferedAmount', {
          get: () => 256 * 1024,
          configurable: true,
        });
        const origSend = dc.send.bind(dc);
        dc.send = (data) => {
          sendCount++;
          origSend(data);
        };
        return dc;
      };

      const dt1 = new DataTransfer();
      dt1.items.add(new File([new Uint8Array(128 * 1024)], 'abort_test.bin'));
      const input = document.getElementById('fileInput');
      input.files = dt1.files;
      input.dispatchEvent(new Event('change'));
      document.getElementById('sendFile').click();

      const waitFirstChunk = setInterval(() => {
        if (sendCount >= 1) {
          clearInterval(waitFirstChunk);
          document.getElementById('abortButton').click();
          const countAfterAbort = sendCount;
          if (capturedDc) {
            capturedDc.dispatchEvent(new Event('bufferedamountlow'));
          }
          // Restore prototype before second transfer
          RTCPeerConnection.prototype.createDataChannel = origCreateDataChannel;

          setTimeout(() => {
            const stateAfterAbort = {
              pc1IsNull: pc1 === null, // eslint-disable-line no-undef
              pc2IsNull: pc2 === null, // eslint-disable-line no-undef
              statsCleared: statsInterval === null, // eslint-disable-line no-undef
              sendCountUnchanged: sendCount === countAfterAbort,
            };

            // Transfer a 3-byte file immediately without refreshing
            const dt2 = new DataTransfer();
            dt2.items.add(new File([new Uint8Array([0xaa, 0xbb, 0xcc])], 'small.bin'));
            input.files = dt2.files;
            input.dispatchEvent(new Event('change'));
            document.getElementById('sendFile').click();

            const waitSecond = setInterval(async () => {
              const dl = document.getElementById('download');
              if (dl.href && dl.download === 'small.bin') {
                clearInterval(waitSecond);
                const resp = await fetch(dl.href);
                const bytes = Array.from(new Uint8Array(await resp.arrayBuffer()));
                callback({stateAfterAbort, secondFileBytes: bytes});
              }
            }, 20);
          }, 50);
        }
      }, 20);
    });

    expect(result.stateAfterAbort.pc1IsNull).toBe(true);
    expect(result.stateAfterAbort.pc2IsNull).toBe(true);
    expect(result.stateAfterAbort.statsCleared).toBe(true);
    expect(result.stateAfterAbort.sendCountUnchanged).toBe(true);
    expect(result.secondFileBytes).toEqual([0xaa, 0xbb, 0xcc]);
  });
});

