/* eslint no-unused-expressions: 0 */
/*
 *  Copyright (c) 2015 The WebRTC project authors. All Rights Reserved.
 *
 *  Use of this source code is governed by a BSD-style license
 *  that can be found in the LICENSE file in the root of the source
 *  tree.
 */
'use strict';

let pc1;
let pc2;
let sendChannel;
let receiveChannel;
let fileReader;
const bitrateDiv = document.querySelector('div#bitrate');
const fileInput = document.querySelector('input#fileInput');
const abortButton = document.querySelector('button#abortButton');
const downloadAnchor = document.querySelector('a#download');
const sendProgress = document.querySelector('progress#sendProgress');
const receiveProgress = document.querySelector('progress#receiveProgress');
const statusMessage = document.querySelector('span#status');
const sendFileButton = document.querySelector('button#sendFile');

let receiveBuffer = [];
let receivedSize = 0;
let onBufferedAmountLow = null;
let abortCurrentTransfer = null;

const HIGH_WATER_MARK = 256 * 1024;
const LOW_WATER_MARK = 64 * 1024;

let bytesPrev = 0;
let timestampPrev = 0;
let timestampStart;
let statsInterval = null;
let bitrateMax = 0;

sendFileButton.addEventListener('click', () => createConnection());
fileInput.addEventListener('change', handleFileInputChange, false);
abortButton.addEventListener('click', () => {
  if (abortCurrentTransfer) {
    abortCurrentTransfer();
  } else if (fileReader && fileReader.readyState === 1) {
    console.log('Abort read!');
    fileReader.abort();
  }
});

async function handleFileInputChange() {
  const file = fileInput.files[0];
  if (!file) {
    console.log('No file chosen');
  } else {
    sendFileButton.disabled = false;
  }
}

async function createConnection() {
  abortButton.disabled = false;
  sendFileButton.disabled = true;
  pc1 = new RTCPeerConnection();
  console.log('Created local peer connection object pc1');

  sendChannel = pc1.createDataChannel('sendDataChannel');
  sendChannel.binaryType = 'arraybuffer';
  console.log('Created send data channel');

  sendChannel.addEventListener('open', onSendChannelStateChange);
  sendChannel.addEventListener('close', onSendChannelStateChange);
  sendChannel.addEventListener('error', onError);

  pc1.addEventListener('icecandidate', async event => {
    console.log('Local ICE candidate: ', event.candidate);
    await pc2.addIceCandidate(event.candidate);
  });

  pc2 = new RTCPeerConnection();
  console.log('Created remote peer connection object pc2');

  pc2.addEventListener('icecandidate', async event => {
    console.log('Remote ICE candidate: ', event.candidate);
    await pc1.addIceCandidate(event.candidate);
  });
  pc2.addEventListener('datachannel', receiveChannelCallback);

  try {
    const offer = await pc1.createOffer();
    await gotLocalDescription(offer);
  } catch (e) {
    console.log('Failed to create session description: ', e);
  }

  fileInput.disabled = true;
}

function sendData() {
  const file = fileInput.files[0];
  console.log(`File is ${[file.name, file.size, file.type, file.lastModified].join(' ')}`);

  // Handle 0 size files.
  statusMessage.textContent = '';
  downloadAnchor.textContent = '';
  if (file.size === 0) {
    bitrateDiv.innerHTML = '';
    statusMessage.textContent = 'File is empty, please select a non-empty file';
    closeDataChannels();
    return;
  }
  sendProgress.max = file.size;
  receiveProgress.max = file.size;
  const chunkSize = 16384;
  fileReader = new FileReader();
  let offset = 0;
  let isPaused = false;
  let isAborted = false;

  sendChannel.bufferedAmountLowThreshold = LOW_WATER_MARK;

  const cleanupTransfer = () => {
    if (sendChannel && onBufferedAmountLow) {
      sendChannel.removeEventListener('bufferedamountlow', onBufferedAmountLow);
    }
    onBufferedAmountLow = null;
    abortCurrentTransfer = null;
  };

  abortCurrentTransfer = () => {
    if (isAborted) {
      return;
    }
    isAborted = true;
    isPaused = false;
    cleanupTransfer();
    if (fileReader && fileReader.readyState === 1) {
      console.log('Abort read!');
      fileReader.abort();
    }
    if (sendChannel) {
      closeDataChannels();
    }
  };

  onBufferedAmountLow = () => {
    if (!isPaused || isAborted || !sendChannel || sendChannel.readyState !== 'open') {
      return;
    }
    isPaused = false;
    if (offset < file.size) {
      readSlice(offset);
    }
  };
  sendChannel.addEventListener('bufferedamountlow', onBufferedAmountLow);

  fileReader.addEventListener('error', error => {
    cleanupTransfer();
    console.error('Error reading file:', error);
  });
  fileReader.addEventListener('abort', event => {
    cleanupTransfer();
    console.log('File reading aborted:', event);
  });
  fileReader.addEventListener('load', e => {
    if (isAborted || !sendChannel || sendChannel.readyState !== 'open') {
      cleanupTransfer();
      return;
    }
    console.log('FileRead.onload ', e);
    sendChannel.send(e.target.result);
    offset += e.target.result.byteLength;
    sendProgress.value = offset;
    if (offset < file.size) {
      if (sendChannel.bufferedAmount >= HIGH_WATER_MARK) {
        isPaused = true;
      } else {
        readSlice(offset);
      }
    } else {
      cleanupTransfer();
    }
  });
  const readSlice = o => {
    console.log('readSlice ', o);
    const slice = file.slice(offset, o + chunkSize);
    fileReader.readAsArrayBuffer(slice);
  };
  readSlice(0);
}

function closeDataChannels() {
  console.log('Closing data channels');
  if (statsInterval) {
    clearInterval(statsInterval);
    statsInterval = null;
  }
  receiveBuffer = [];
  receivedSize = 0;
  receiveBuffer = [];
  if (sendChannel) {
    if (onBufferedAmountLow) {
      sendChannel.removeEventListener('bufferedamountlow', onBufferedAmountLow);
      onBufferedAmountLow = null;
    }
    sendChannel.close();
    console.log(`Closed data channel with label: ${sendChannel.label}`);
    sendChannel = null;
  }
  abortCurrentTransfer = null;
  fileReader = null;
  if (receiveChannel) {
    receiveChannel.onmessage = null;
    receiveChannel.close();
    console.log(`Closed data channel with label: ${receiveChannel.label}`);
    receiveChannel = null;
  }
  if (pc1) {
    pc1.close();
    pc1 = null;
  }
  if (pc2) {
    pc2.close();
    pc2 = null;
  }
  console.log('Closed peer connections');

  // re-enable the file select
  fileInput.disabled = false;
  abortButton.disabled = true;
  sendFileButton.disabled = false;
}

async function gotLocalDescription(desc) {
  await pc1.setLocalDescription(desc);
  console.log(`Offer from pc1\n ${desc.sdp}`);
  await pc2.setRemoteDescription(desc);
  try {
    const answer = await pc2.createAnswer();
    await gotRemoteDescription(answer);
  } catch (e) {
    console.log('Failed to create session description: ', e);
  }
}

async function gotRemoteDescription(desc) {
  await pc2.setLocalDescription(desc);
  console.log(`Answer from pc2\n ${desc.sdp}`);
  await pc1.setRemoteDescription(desc);
}

function receiveChannelCallback(event) {
  console.log('Receive Channel Callback');
  receiveChannel = event.channel;
  receiveChannel.binaryType = 'arraybuffer';
  receiveChannel.onmessage = onReceiveMessageCallback;
  receiveChannel.onopen = onReceiveChannelStateChange;
  receiveChannel.onclose = onReceiveChannelStateChange;

  receivedSize = 0;
  receiveBuffer = [];
  bitrateMax = 0;
  downloadAnchor.textContent = '';
  downloadAnchor.removeAttribute('download');
  if (downloadAnchor.href) {
    URL.revokeObjectURL(downloadAnchor.href);
    downloadAnchor.removeAttribute('href');
  }
}

function onReceiveMessageCallback(event) {
  console.log(`Received Message ${event.data.byteLength}`);
  receiveBuffer.push(event.data);
  receivedSize += event.data.byteLength;
  receiveProgress.value = receivedSize;

  // we are assuming that our signaling protocol told
  // about the expected file size (and name, hash, etc).
  const file = fileInput.files[0];
  if (receivedSize === file.size) {
    const received = new Blob(receiveBuffer);
    receiveBuffer = [];

    downloadAnchor.href = URL.createObjectURL(received);
    downloadAnchor.download = file.name;
    downloadAnchor.textContent =
      `Click to download '${file.name}' (${file.size} bytes)`;
    downloadAnchor.style.display = 'block';

    const bitrate = Math.round(receivedSize * 8 /
      ((new Date()).getTime() - timestampStart));
    bitrateDiv.innerHTML =
      `<strong>Average Bitrate:</strong> ${bitrate} kbits/sec (max: ${bitrateMax} kbits/sec)`;

    if (statsInterval) {
      clearInterval(statsInterval);
      statsInterval = null;
    }

    closeDataChannels();
  }
}

function onSendChannelStateChange() {
  if (sendChannel) {
    const {readyState} = sendChannel;
    console.log(`Send channel state is: ${readyState}`);
    if (readyState === 'open') {
      sendData();
    }
  }
}

function onError(error) {
  if (sendChannel) {
    console.error('Error in sendChannel:', error);
    closeDataChannels();
    return;
  }
  console.log('Error in sendChannel which is already closed:', error);
}

async function onReceiveChannelStateChange() {
  if (receiveChannel) {
    const readyState = receiveChannel.readyState;
    console.log(`Receive channel state is: ${readyState}`);
    if (readyState === 'open') {
      timestampStart = (new Date()).getTime();
      timestampPrev = timestampStart;
      statsInterval = setInterval(displayStats, 500);
      await displayStats();
    }
  }
}

// display bitrate statistics.
async function displayStats() {
  if (pc2 && pc2.iceConnectionState === 'connected') {
    const stats = await pc2.getStats();
    let activeCandidatePair;
    stats.forEach(report => {
      if (report.type === 'transport') {
        activeCandidatePair = stats.get(report.selectedCandidatePairId);
      }
    });
    if (activeCandidatePair) {
      if (timestampPrev === activeCandidatePair.timestamp) {
        return;
      }
      // calculate current bitrate
      const bytesNow = activeCandidatePair.bytesReceived;
      const bitrate = Math.round((bytesNow - bytesPrev) * 8 /
        (activeCandidatePair.timestamp - timestampPrev));
      bitrateDiv.innerHTML = `<strong>Current Bitrate:</strong> ${bitrate} kbits/sec`;
      timestampPrev = activeCandidatePair.timestamp;
      bytesPrev = bytesNow;
      if (bitrate > bitrateMax) {
        bitrateMax = bitrate;
      }
    }
  }
}
