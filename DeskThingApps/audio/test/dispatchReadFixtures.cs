// Compiled with the unmodified production C# declarations. These managed
// dispatch objects never launch or contact a media player.
public static partial class EvoDispatchProperty
{
    [DllImport("oleaut32.dll")]
    private static extern int VariantCopy(IntPtr destination, IntPtr source);

    private static void CheckNativeVariantCanary()
    {
        var size = IntPtr.Size == 8 ? 24 : 16;
        var source = Marshal.AllocCoTaskMem(size);
        // Reserve the full ABI size plus a guard; never deliberately write past
        // an allocation. Bytes 16..23 show why the former x64 size was unsafe.
        var destination = Marshal.AllocCoTaskMem(size + 16);
        try
        {
            for (var index = 0; index < size; index++) Marshal.WriteByte(source, index, 0);
            for (var index = 0; index < size + 16; index++) Marshal.WriteByte(destination, index, 0xA5);
            for (var index = 0; index < 16; index++) Marshal.WriteByte(destination, index, 0);
            Marshal.GetNativeVariantForObject(42L, source);
            for (var index = 16; index < size; index++) Marshal.WriteByte(source, index, 0x3C);
            Marshal.ThrowExceptionForHR(VariantCopy(destination, source));
            Check((long)Marshal.GetObjectForNativeVariant(destination) == 42L, "native scalar copied");
            for (var index = 16; index < size; index++)
                Check(Marshal.ReadByte(destination, index) == 0x3C, "native copy writes beyond former 16-byte size");
            for (var index = size; index < size + 16; index++)
                Check(Marshal.ReadByte(destination, index) == 0xA5, "full VARIANT allocation keeps guard intact");
        }
        finally
        {
            VariantClear(source); VariantClear(destination);
            Marshal.FreeCoTaskMem(source); Marshal.FreeCoTaskMem(destination);
        }
    }

    private sealed class FakeDispatch : IDispatch
    {
        public int Id = 71;
        public int ResolveError;
        public int InvokeError;
        public int Lookups;
        public int Calls;
        public string Name;
        public short Flags;
        public object[] Arguments;
        public object Value;
        public Func<string, object[], object> Read;
        public Func<int, object> NumericRead;
        public int GetTypeInfoCount(out uint count) { count = 0; return 0; }
        public int GetTypeInfo(uint index, int locale, out System.Runtime.InteropServices.ComTypes.ITypeInfo info)
        { info = null; return unchecked((int)0x80004001); }
        public int GetIDsOfNames(ref Guid iid, string[] names, uint count, int locale, int[] ids)
        {
            Lookups++;
            Check(iid == Guid.Empty && count == 1 && names.Length == 1, "one name against IID_NULL");
            Name = names[0]; ids[0] = Id;
            return ResolveError;
        }
        public int Invoke(int id, ref Guid iid, int locale, short flags,
            ref System.Runtime.InteropServices.ComTypes.DISPPARAMS parameters,
            IntPtr result, IntPtr exceptionInfo, IntPtr argumentError)
        {
            Calls++;
            Check((NumericRead != null || id == Id) && iid == Guid.Empty, "resolved ID for this object");
            Check(parameters.cNamedArgs == 0 && parameters.rgdispidNamedArgs == IntPtr.Zero, "positional arguments only");
            Flags = flags;
            var size = IntPtr.Size == 8 ? 24 : 16;
            Arguments = new object[parameters.cArgs];
            for (var index = 0; index < Arguments.Length; index++)
                Arguments[index] = Marshal.GetObjectForNativeVariant(IntPtr.Add(parameters.rgvarg, index * size));
            if (NumericRead != null)
            {
                Check(flags == 2 && parameters.cArgs == 0, "existing numeric property get");
                Value = NumericRead(id);
            }
            else if (Read != null)
            {
                var original = (object[])Arguments.Clone(); Array.Reverse(original);
                Value = Read(Name, original);
            }
            Marshal.GetNativeVariantForObject(Value, result);
            return InvokeError;
        }
    }

    private static void Check(bool condition, string message)
    { if (!condition) throw new Exception(message); }

    public static Dictionary<string, string> RunDispatchReadFixtures()
    {
        var results = new Dictionary<string, string>();
        CheckNativeVariantCanary();
        results["native_variant_copy_requires_full_abi_size"] = "pass";
        var item = new FakeDispatch { Value = 42 };
        Check((int)CallNamed(item, "GetKey", new object[0]) == 42, "numeric return");
        Check(item.Flags == 1 && item.Arguments.Length == 0, "method flag, empty args");
        results["method_with_no_arguments"] = "pass";

        item.Value = "Titre été";
        Check((string)CallNamed(item, "Get", new object[] { "Name", false }) == "Titre été", "Unicode result");
        Check(item.Arguments.Length == 2 && (bool)item.Arguments[0] == false && (string)item.Arguments[1] == "Name", "native argument reversal and BOOL/string types");
        results["unicode_and_reverse_variant_arguments"] = "pass";

        item.Id = 203; item.Value = 15.125;
        Check((double)CallNamed(item, "Duration", new object[] { 3 }) == 15.125, "fresh numeric result");
        var other = new FakeDispatch { Id = 9, Value = false };
        Check(!(bool)CallNamed(other, "Duration", new object[0]), "another object, same name");
        Check(item.Lookups == 3 && other.Lookups == 1, "resolve every object and call");
        results["names_and_values_are_never_cached"] = "pass";

        item.Value = null;
        Check(CallNamed(item, "GetPlayingFile", new object[0]) == null, "null object return");
        var nested = new FakeDispatch { Value = "Nested" };
        item.Value = nested;
        var returned = CallNamed(item, "GetZones", new object[0]);
        Check(object.ReferenceEquals(returned, nested), "object return survives variant cleanup");
        Check((string)CallNamed(returned, "Get", new object[] { "Name", false }) == "Nested", "returned object remains usable");
        results["null_and_nested_dispatch_lifetime"] = "pass";

        const int unknownName = unchecked((int)0x80020006);
        var missing = new FakeDispatch { ResolveError = unknownName };
        try { CallNamed(missing, "Missing", new object[0]); throw new Exception("Expected name error"); }
        catch (COMException error) { Check(error.ErrorCode == unknownName && missing.Calls == 0, "name error preserved without invoke"); }
        results["lookup_error_does_not_invoke"] = "pass";

        const int methodFailure = unchecked((int)0x80020009);
        var failing = new FakeDispatch { InvokeError = methodFailure, Value = "allocated error result" };
        for (var index = 0; index < 32; index++)
        {
            try { CallNamed(failing, "Get", new object[] { "Name", false }); throw new Exception("Expected invocation error"); }
            catch (COMException error) { Check(error.ErrorCode == methodFailure, "invocation HRESULT preserved"); }
        }
        failing.InvokeError = 0; failing.Value = "Recovered";
        Check((string)CallNamed(failing, "Get", new object[] { "Name", false }) == "Recovered", "later request remains usable");
        results["invocation_error_and_recovery"] = "pass";
        return results;
    }

    public sealed class JRiverReadFixture
    {
        public int ActiveZone = 2;
        public string Title = "First";
        public string Artist = "";
        public string AlbumArtist = "Album Artist";
        public string Album = "Album";
        public int State = 1;
        public double Position = 5.25;
        public double Duration = 180;
        public bool FailTitle;
        public object Application;
        public object Zones;
        public object Zone;
        public object File;
        public object Playback;
        public readonly List<string> Calls = new List<string>();
        public JRiverReadFixture()
        {
            var playback = new FakeDispatch();
            Playback = playback;
            // Existing numeric dispatch getters use fixed documented playback
            // IDs; the fake shares the production IDispatch marshaling path.
            File = new FakeDispatch { Read = delegate(string name, object[] args) {
                Calls.Add("File." + name);
                if (name == "GetKey") return 314;
                if (name != "Get") throw new Exception("Unexpected file read " + name);
                Check(args.Length == 2 && args[1] is bool && !(bool)args[1], "Get field Boolean argument");
                switch ((string)args[0]) {
                    case "Name": if (FailTitle) throw new COMException("closed", unchecked((int)0x80004005)); return Title;
                    case "Artist": return Artist;
                    case "Album Artist": return AlbumArtist;
                    case "Album": return Album;
                    default: throw new Exception("Unknown field");
                }
            }};
            Zone = new FakeDispatch { Read = delegate(string name, object[] args) {
                Calls.Add("Zone." + name);
                if (name == "GetPlayingFile") return File;
                if (name == "GetPlayback") return Playback;
                throw new Exception("Unexpected zone read");
            }};
            Zones = new FakeDispatch { Read = delegate(string name, object[] args) {
                Calls.Add("Zones." + name);
                if (name == "GetActiveZone") return ActiveZone;
                if (name == "GetZone") { Check((int)args[0] == ActiveZone, "fresh zone argument"); return Zone; }
                throw new Exception("Unexpected zones read");
            }};
            Application = new FakeDispatch { Read = delegate(string name, object[] args) {
                Calls.Add("Application." + name);
                Check(name == "GetZones", "only GetZones on application"); return Zones;
            }};
            playback.NumericRead = delegate(int id) {
                Calls.Add("Playback." + id);
                if (id == 1) return State;
                if (id == 3) return Position;
                if (id == 4) return Duration;
                throw new Exception("Unexpected playback property");
            };
        }
    }
}
