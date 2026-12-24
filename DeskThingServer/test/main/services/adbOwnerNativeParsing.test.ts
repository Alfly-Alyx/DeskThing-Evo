import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OWNER_INSPECTION_SCRIPT } from '../../../src/main/services/adbOwnerInspector'

// Compile the production parser with a reflection-only fixture companion.
// No socket is opened and no native process/TCP query is invoked by these tests.
const fixtures = String.raw`
public static class NativeOwnerParserFixtures
{
    private static readonly System.Type OwnerType = typeof(EvoPrivateAdbOwner);
    private const System.Reflection.BindingFlags PrivateStatic =
        System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static;
    private static readonly System.Reflection.MethodInfo Parse = OwnerType.GetMethod("ParseListeners", PrivateStatic);
    private static readonly System.Reflection.MethodInfo Select = OwnerType.GetMethod("SelectListener", PrivateStatic);
    private static int count;

    private static void Put(byte[] bytes, int offset, uint value) {
        System.Array.Copy(System.BitConverter.GetBytes(value), 0, bytes, offset, 4);
    }
    private static byte[] Row4(uint state, uint address, uint port, uint pid) {
        byte[] bytes = new byte[28];
        Put(bytes, 0, 1); Put(bytes, 4, state); Put(bytes, 8, address);
        Put(bytes, 12, port); Put(bytes, 24, pid);
        return bytes;
    }
    private static byte[] Row6(uint state, uint port, uint pid) {
        byte[] bytes = new byte[60];
        Put(bytes, 0, 1); bytes[19] = 1;
        Put(bytes, 24, port); Put(bytes, 52, state); Put(bytes, 56, pid);
        return bytes;
    }
    private static void ParseOne(byte[] bytes, uint family, object rows) {
        System.IntPtr buffer = System.Runtime.InteropServices.Marshal.AllocHGlobal(System.Math.Max(1, bytes.Length));
        try {
            System.Runtime.InteropServices.Marshal.Copy(bytes, 0, buffer, bytes.Length);
            Parse.Invoke(null, new object[] {buffer, (uint)bytes.Length, family, rows});
        } finally { System.Runtime.InteropServices.Marshal.FreeHGlobal(buffer); }
    }
    private static object Owner(byte[] v4, byte[] v6) {
        System.Type rowType = OwnerType.GetNestedType("Listener", System.Reflection.BindingFlags.NonPublic);
        object rows = System.Activator.CreateInstance(typeof(System.Collections.Generic.List<>).MakeGenericType(rowType));
        ParseOne(v4, 2, rows); ParseOne(v6, 23, rows);
        return Select.Invoke(null, new object[] {rows});
    }
    private static void Check(byte[] v4, byte[] v6, int expected, bool present = false) {
        int actual = 0;
        object owner = null;
        try { owner = Owner(v4, v6); }
        catch (System.Exception error) {
            while (error.InnerException != null) error = error.InnerException;
            System.Reflection.FieldInfo field = error.GetType().GetField("Code");
            if (field == null) throw;
            actual = (int)field.GetValue(error);
        }
        if (actual != expected) throw new System.Exception("Expected " + expected + ", actual " + actual);
        if (expected == 0) {
            if ((owner != null) != present) throw new System.Exception("Unexpected listener presence");
            if (owner != null) {
                if ((uint)owner.GetType().GetField("Pid").GetValue(owner) != 123 ||
                    (string)owner.GetType().GetField("Address").GetValue(owner) != "127.0.0.1")
                    throw new System.Exception("Wrong parsed listener identity");
            }
        }
        count++;
    }
    public static int Run() {
        count = 0;
        byte[] empty = new byte[4];
        byte[] private4 = Row4(2, 0x0100007F, 0xAE13, 123);
        byte[] private6 = Row6(2, 0xAE13, 123);
        Check(empty, empty, 0);
        Check(new byte[3], empty, 41);
        Check(new byte[] {1,0,0,0}, empty, 41);
        Check(empty, new byte[] {1,0,0,0}, 41);
        Check(new byte[] {255,255,255,255}, empty, 41);
        Check(private4, empty, 0, true);
        Check(Row4(2, 0x0100007F, 0xFFFFAE13, 123), empty, 0, true);
        Check(Row4(2, 0, 0xAE13, 123), empty, 43);
        Check(Row4(2, 0x0200007F, 0xAE13, 123), empty, 43);
        Check(Row4(2, 0x0100007F, 0xAE13, 0), empty, 45);
        Check(empty, private6, 43);
        Check(private4, private6, 42);
        byte[] duplicate = new byte[52];
        Put(duplicate, 0, 2); System.Array.Copy(private4, 4, duplicate, 4, 24);
        System.Array.Copy(private4, 4, duplicate, 28, 24);
        Check(duplicate, empty, 42);
        byte[] any6 = Row6(2, 0xAE13, 123); any6[19] = 0;
        Check(empty, any6, 43);
        Check(Row4(5, 0x0100007F, 0xAE13, 123), empty, 0);
        Check(empty, Row6(5, 0xAE13, 123), 0);
        Check(Row4(2, 0x0100007F, 0xAF13, 123), Row6(2, 0xAF13, 123), 0);
        Check(Row4(2, 0x0100007F, 0x13AE, 123), empty, 0);
        Check(private4, Row6(2, 0xAF13, 123), 0, true);
        return count;
    }
}
`

describe.runIf(process.platform === 'win32')('native private ADB owner table parser', () => {
  // A fresh CI worker also compiles the C# fixture. Allow the existing 30-second
  // child-process budget plus harness overhead, without changing parser limits.
  it('enforces bounded IPv4/IPv6 listener parsing and refusal rules on 19 synthetic tables', () => {
    const nativeCode = OWNER_INSPECTION_SCRIPT.match(/Add-Type -TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/)?.[1]
    expect(nativeCode).toBeDefined()
    const script = `$ErrorActionPreference='Stop'\nAdd-Type -TypeDefinition @'\n${nativeCode}\n${fixtures}\n'@\n[NativeOwnerParserFixtures]::Run()`
    const result = execFileSync(
      join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 }
    )
    expect(result.trim()).toBe('19')
  }, 35_000)
})
