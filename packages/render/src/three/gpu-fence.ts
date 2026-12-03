const NEXT_TASK_DELAY_MS = 0;

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, NEXT_TASK_DELAY_MS));
}

export async function webGlCommandsDone(gl: WebGL2RenderingContext): Promise<void> {
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (sync === null) return;
  gl.flush();
  try {
    while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) await nextTask();
  } finally {
    gl.deleteSync(sync);
  }
}
