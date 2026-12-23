'use strict';

const binary = file => /\.(dll|addon(?:32|64)?|asi|exe)$/i.test(file);
const isLockableFile = row => row.present && binary(row.rel);

module.exports = { binary, isLockableFile };
