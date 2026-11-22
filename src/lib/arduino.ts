export interface ArduinoRepReading {
  angle: number;
  reps: number;
  raw?: string;
}

export interface ArduinoConnection {
  sendExerciseCode: (code: 1 | 2 | 3) => Promise<void>;
  disconnect: () => Promise<void>;
}

export async function connectArduino(
  onStatusUpdate: (status: string) => void,
  onRepData: (reading: ArduinoRepReading) => void,
  onRawPacket?: (raw: string) => void
): Promise<ArduinoConnection | null> {
  const nav = navigator as Navigator & {
    serial?: {
      requestPort: () => Promise<any>;
    };
  };

  if (!nav.serial || typeof nav.serial.requestPort !== "function") {
    onStatusUpdate("Web Serial requires Chrome or Edge on localhost or HTTPS.");
    return null;
  }

  let port: any;
  try {
    port = await nav.serial.requestPort();
  } catch (err) {
    onStatusUpdate(
      err instanceof Error && err.name === "NotFoundError"
        ? "No serial port selected."
        : `Serial selection failed: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
  }

  try {
    await port.open({ baudRate: 9600 });
  } catch (err) {
    onStatusUpdate(
      `Failed to open port (close Arduino Serial Monitor?): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return null;
  }

  onStatusUpdate("Connected via USB Serial (9600 baud)");

  const textDecoder = new TextDecoderStream();
  const pipeDone = port.readable
    ? port.readable.pipeTo(textDecoder.writable).catch(() => {})
    : Promise.resolve();
  const reader = textDecoder.readable.getReader();

  let buffer = "";
  let closed = false;

  const readPromise = (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;

        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;

          onRawPacket?.(line);

          const parts = line.split(",").map((s) => Number(s.trim()));
          if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
            onRepData({
              angle: parts[0],
              reps: Math.max(0, Math.floor(parts[1])),
              raw: line,
            });
          } else if (parts.length === 1 && Number.isFinite(parts[0])) {
            onRepData({
              angle: 0,
              reps: Math.max(0, Math.floor(parts[0])),
              raw: line,
            });
          }
        }
      }
    } catch {
      if (!closed) {
        onStatusUpdate("USB Serial disconnected.");
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
      await pipeDone;
    }
  })();

  const sendExerciseCode = async (code: 1 | 2 | 3) => {
    if (!port?.writable || closed) return;
    const writer = port.writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode(String(code)));
      onStatusUpdate(`USB IMU set to exercise ${code}`);
    } catch (err) {
      onStatusUpdate(
        `Failed to send exercise ${code}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    } finally {
      try {
        writer.releaseLock();
      } catch {
        // ignore
      }
    }
  };

  const disconnect = async () => {
    closed = true;
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
    await readPromise.catch(() => {});
    try {
      await port.close();
    } catch {
      // ignore
    }
  };

  return { sendExerciseCode, disconnect };
}