import { NfsError } from "./errors";

const UINT32_MAX = 0xffff_ffff;
const UINT64_MAX = 0xffff_ffff_ffff_ffffn;

export class XdrWriter {
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  uint32(value: number): this {
    if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
      throw new RangeError(`Invalid XDR uint32: ${value}`);
    }

    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, false);
    return this.append(bytes);
  }

  uint64(value: bigint): this {
    if (value < 0n || value > UINT64_MAX) {
      throw new RangeError(`Invalid XDR uint64: ${value}`);
    }

    return this.uint32(Number(value >> 32n)).uint32(
      Number(value & 0xffff_ffffn),
    );
  }

  bool(value: boolean): this {
    return this.uint32(value ? 1 : 0);
  }

  fixedOpaque(value: Uint8Array): this {
    this.append(value);
    const padding = paddedLength(value.length) - value.length;
    if (padding > 0) {
      this.append(new Uint8Array(padding));
    }
    return this;
  }

  opaque(value: Uint8Array): this {
    return this.uint32(value.length).fixedOpaque(value);
  }

  string(value: string): this {
    return this.opaque(new TextEncoder().encode(value));
  }

  bytes(value: Uint8Array): this {
    return this.append(value);
  }

  finish(): Uint8Array {
    const result = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      result.set(part, offset);
      offset += part.length;
    }
    return result;
  }

  private append(value: Uint8Array): this {
    this.parts.push(value);
    this.length += value.length;
    return this;
  }
}

export class XdrReader {
  private offset = 0;

  constructor(private readonly input: Uint8Array) {}

  get remaining(): number {
    return this.input.length - this.offset;
  }

  uint32(): number {
    this.require(4);
    const value = new DataView(
      this.input.buffer,
      this.input.byteOffset + this.offset,
      4,
    ).getUint32(0, false);
    this.offset += 4;
    return value;
  }

  uint64(): bigint {
    const high = BigInt(this.uint32());
    const low = BigInt(this.uint32());
    return (high << 32n) | low;
  }

  bool(): boolean {
    const value = this.uint32();
    if (value !== 0 && value !== 1) {
      throw new NfsError("protocol", `Invalid XDR boolean: ${value}`);
    }
    return value === 1;
  }

  fixedOpaque(length: number): Uint8Array {
    if (!Number.isInteger(length) || length < 0) {
      throw new NfsError("protocol", `Invalid XDR length: ${length}`);
    }

    const padded = paddedLength(length);
    this.require(padded);
    const value = this.input.slice(this.offset, this.offset + length);
    this.offset += padded;
    return value;
  }

  opaque(maxLength: number): Uint8Array {
    const length = this.uint32();
    if (length > maxLength) {
      throw new NfsError(
        "protocol",
        `XDR opaque value exceeds ${maxLength} bytes`,
      );
    }
    return this.fixedOpaque(length);
  }

  string(maxLength: number): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      this.opaque(maxLength),
    );
  }

  rest(): Uint8Array {
    const value = this.input.slice(this.offset);
    this.offset = this.input.length;
    return value;
  }

  done(): void {
    if (this.remaining !== 0) {
      throw new NfsError(
        "protocol",
        `Unexpected ${this.remaining} trailing XDR bytes`,
      );
    }
  }

  private require(length: number): void {
    if (length > this.remaining) {
      throw new NfsError("protocol", "Truncated XDR value");
    }
  }
}

function paddedLength(length: number): number {
  return (length + 3) & ~3;
}
