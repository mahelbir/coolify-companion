import {startStack, stopStack} from './stack.js';

export default function globalSetup() {
  startStack();
  return stopStack;
}
