/** The files an agent is about to write again: what a person changed in them since is taken now, before the edit covers it. */
import { captureEditOf } from '@rigour-labs/core';
import type { Part } from './moments.js';

export const correctionsBeforeEdit: Part = event => {
    for (const file of event.files) captureEditOf(file);
    return undefined;
};
