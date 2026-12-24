// Compiled with the production C# extracted from windowsMediaBridge.ps1.
// These managed interfaces never open an audio device or control a player.
public static class CoreAudioSessionTests
{
    private const int Failure = unchecked((int)0x80004005);

    private sealed class Session : EvoCoreAudio.IAudioSessionControl,
        EvoCoreAudio.IAudioSessionControl2, EvoCoreAudio.IAudioMeterInformation
    {
        public string Id;
        public uint Pid;
        public EvoAudioSessionState State = EvoAudioSessionState.Active;
        public float Peak = 0.2f;
        public int StateResult;
        public int ProcessResult;
        public int Reads;
        public int StateReads;
        public int ProcessReads;
        public Session(string id, uint pid) { Id = id; Pid = pid; }
        public int GetState(out EvoAudioSessionState state) { Reads++; StateReads++; state = State; return StateResult; }
        public int GetProcessId(out uint pid) { Reads++; ProcessReads++; pid = Pid; return ProcessResult; }
        public int GetSessionInstanceIdentifier(out string id) { Reads++; id = Id; return 0; }
        public int GetSessionIdentifier(out string id) { id = Id; return 0; }
        public int GetPeakValue(out float peak) { Reads++; peak = Peak; return 0; }
        public int GetDisplayName(out string name) { name = Id; return 0; }
        public int SetDisplayName(string value, ref System.Guid context) { return 0; }
        public int GetIconPath(out string path) { path = ""; return 0; }
        public int SetIconPath(string value, ref System.Guid context) { return 0; }
        public int GetGroupingParam(out System.Guid grouping) { grouping = System.Guid.Empty; return 0; }
        public int SetGroupingParam(ref System.Guid grouping, ref System.Guid context) { return 0; }
        public int RegisterAudioSessionNotification(System.IntPtr client) { return 0; }
        public int UnregisterAudioSessionNotification(System.IntPtr client) { return 0; }
        public int IsSystemSoundsSession() { return 1; }
        public int SetDuckingPreference(bool optOut) { return 0; }
        public int GetMeteringChannelCount(out int count) { count = 1; return 0; }
        public int GetChannelsPeakValues(int count, float[] peaks) { return 0; }
        public int QueryHardwareSupport(out int mask) { mask = 0; return 0; }
    }

    private sealed class Manager : EvoCoreAudio.IAudioSessionManager2, EvoCoreAudio.IAudioSessionEnumerator
    {
        public readonly System.Collections.Generic.List<Session> Sessions = new System.Collections.Generic.List<Session>();
        public readonly System.Collections.Generic.List<string> Order = new System.Collections.Generic.List<string>();
        public EvoCoreAudio.IEvoSessionNotification Listener;
        public int Enumerations;
        public int Unregistrations;
        public int RegistrationResult;
        public int EnumerationResult;
        public int CountResult;
        public int RegisterSessionNotification(EvoCoreAudio.IEvoSessionNotification listener)
        { Order.Add("register"); Listener = listener; return RegistrationResult; }
        public int UnregisterSessionNotification(EvoCoreAudio.IEvoSessionNotification listener)
        { Unregistrations++; Listener = null; return 0; }
        public int GetSessionEnumerator(out EvoCoreAudio.IAudioSessionEnumerator enumerator)
        { Order.Add("enumerate"); Enumerations++; enumerator = this; return EnumerationResult; }
        public int GetCount(out int count) { Order.Add("count"); count = Sessions.Count; return CountResult; }
        public int GetSession(int index, out EvoCoreAudio.IAudioSessionControl control)
        { control = Sessions[index]; return 0; }
        public int GetAudioSessionControl(ref System.Guid id, uint flags, out System.IntPtr value)
        { value = System.IntPtr.Zero; return 0; }
        public int GetSimpleAudioVolume(ref System.Guid id, uint flags, out System.IntPtr value)
        { value = System.IntPtr.Zero; return 0; }
        public int RegisterDuckNotification(string id, System.IntPtr value) { return 0; }
        public int UnregisterDuckNotification(System.IntPtr value) { return 0; }
    }

    private sealed class Device : EvoCoreAudio.IMMDevice
    {
        public string Id;
        public Manager Manager;
        public int Activations;
        public System.Threading.ApartmentState Apartment;
        public Device(string id, Manager manager) { Id = id; Manager = manager; }
        public int Activate(ref System.Guid iid, uint context, System.IntPtr parameters, out object instance)
        {
            Activations++;
            Apartment = System.Threading.Thread.CurrentThread.GetApartmentState();
            instance = Manager;
            return 0;
        }
        public int OpenPropertyStore(uint access, out System.IntPtr properties) { properties = System.IntPtr.Zero; return 0; }
        public int GetId(out string id) { id = Id; return 0; }
        public int GetState(out uint state) { state = 1; return 0; }
    }

    private sealed class Devices : EvoCoreAudio.IMMDeviceEnumerator, EvoCoreAudio.IMMDeviceCollection
    {
        public readonly System.Collections.Generic.List<Device> All = new System.Collections.Generic.List<Device>();
        public Device Default;
        public int EnumAudioEndpoints(int flow, uint state, out EvoCoreAudio.IMMDeviceCollection devices)
        { devices = this; return 0; }
        public int GetDefaultAudioEndpoint(int flow, int role, out EvoCoreAudio.IMMDevice endpoint)
        { endpoint = Default; return Default == null ? Failure : 0; }
        public int GetDevice(string id, out EvoCoreAudio.IMMDevice device)
        { device = All.Find(delegate(Device candidate) { return candidate.Id == id; }); return device == null ? Failure : 0; }
        public int RegisterEndpointNotificationCallback(EvoCoreAudio.IEvoDeviceNotifications client) { return 0; }
        public int UnregisterEndpointNotificationCallback(EvoCoreAudio.IEvoDeviceNotifications client) { return 0; }
        public int GetCount(out uint count) { count = (uint)All.Count; return 0; }
        public int Item(uint index, out EvoCoreAudio.IMMDevice device) { device = All[(int)index]; return 0; }
    }

    private static void SetCoreField(string name, object value)
    {
        typeof(EvoCoreAudio).GetField(name,
            System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static).SetValue(null, value);
    }

    private static void InjectDevices(Devices devices, bool notifications)
    {
        EvoCoreAudio.Reset();
        SetCoreField("sharedDeviceEnumerator", devices);
        SetCoreField("endpointNotifications", notifications);
    }

    private static void Check(bool condition, string message)
    { if (!condition) throw new System.Exception(message); }

    private static System.Collections.Generic.List<EvoAudioSessionSample> Read(
        EvoCoreAudio.SessionBucket bucket, long now, params uint[] wanted)
    {
        var result = new System.Collections.Generic.List<EvoAudioSessionSample>();
        bucket.Read(new System.Collections.Generic.HashSet<uint>(wanted), result, now);
        return result;
    }

    private static void MustThrowCom(System.Action action)
    {
        try { action(); }
        catch (System.Runtime.InteropServices.COMException) { return; }
        throw new System.Exception("Failed native interface must invalidate its bucket");
    }

    private static void RegistrationAndFreshValues()
    {
        var manager = new Manager();
        var session = new Session("first", 11);
        manager.Sessions.Add(session);
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            var first = Read(bucket, 1000);
            Check(string.Join(",", manager.Order) == "register,enumerate,count", "Registration must precede first count");
            Check(first.Count == 1 && first[0].State == EvoAudioSessionState.Active, "Initial session missing");
            session.State = EvoAudioSessionState.Inactive;
            session.Peak = 0;
            var paused = Read(bucket, 1100);
            Check(paused.Count == 1 && paused[0].State == EvoAudioSessionState.Inactive && paused[0].Peak == 0, "Pause must be fresh without enumeration");
            session.State = EvoAudioSessionState.Active;
            session.Peak = 0.8f;
            var resumed = Read(bucket, 1200);
            Check(resumed[0].State == EvoAudioSessionState.Active && resumed[0].Peak == 0.8f, "Resumed peak must be fresh");
            Check(manager.Enumerations == 1, "State refresh must reuse the session list");
        }
    }

    private static void NewSessionCallbackSurvivesIncompleteEnumerator()
    {
        var manager = new Manager();
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Check(Read(bucket, 1000).Count == 0, "Expected no initial sessions");
            var added = new Session("new browser", 22);
            manager.Listener.OnSessionCreated(added);
            Check(added.Reads == 0, "Callback must only enqueue, without COM reads");
            var immediate = Read(bucket, 1100);
            Check(immediate.Count == 1 && immediate[0].ProcessId == 22, "New player must appear before the watchdog");
            Check(manager.Enumerations == 1, "Callback must avoid a full scan");
            Check(Read(bucket, 2100).Count == 1, "Enumerator omission must not forget a callback-only live player");
        }
    }

    private static void LostCallbackWatchdogAndDeduplication()
    {
        var manager = new Manager();
        var first = new Session("first", 11);
        manager.Sessions.Add(first);
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Read(bucket, 1000);
            var second = new Session("second", 22);
            manager.Sessions.Add(second);
            Check(Read(bucket, 1999).Count == 1, "Watchdog must not add polling between its deadlines");
            Check(Read(bucket, 2000).Count == 2, "Lost callback must be repaired at the watchdog");
            manager.Listener.OnSessionCreated(new Session("second", 22));
            Check(Read(bucket, 2100).Count == 2, "Callback/enumeration duplicate must appear once");
        }
    }

    private static void ProcessFiltersDoNotMutateCachedInventory()
    {
        var manager = new Manager();
        manager.Sessions.Add(new Session("jriver", 11));
        manager.Sessions.Add(new Session("browser", 22));
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            var one = Read(bucket, 1000, 11);
            var two = Read(bucket, 1100, 22);
            Check(one.Count == 1 && one[0].ProcessId == 11, "Wrong first process filter");
            Check(two.Count == 1 && two[0].ProcessId == 22, "Second filter reused an incomplete list");
            Check(Read(bucket, 1200).Count == 2, "Unfiltered audio discovery lost another player");
            Check(manager.Enumerations == 1, "Filters must share one inventory");
        }
    }

    private static void ExpiredSessionsAndRecreatedProcess()
    {
        var manager = new Manager();
        var old = new Session("old generation", 11);
        manager.Sessions.Add(old);
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Read(bucket, 1000);
            old.State = EvoAudioSessionState.Expired;
            Check(Read(bucket, 1100).Count == 0, "Expired player must disappear immediately");
            manager.Listener.OnSessionCreated(new Session("new generation", 11));
            Check(Read(bucket, 1200).Count == 1, "Recreated session with reused process id must appear");
        }
    }

    private static void RejectedNotificationsKeepFreshEnumeration()
    {
        var manager = new Manager { RegistrationResult = Failure };
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Check(Read(bucket, 1000).Count == 0, "Expected empty inventory");
            manager.Sessions.Add(new Session("new without callbacks", 22));
            Check(Read(bucket, 1001).Count == 1, "Failed notification registration must fall back every read");
            Check(manager.Enumerations == 2, "Fallback did not re-enumerate");
        }
        Check(manager.Unregistrations == 0, "Must not unregister a failed registration");
    }

    private static void NativeErrorsInvalidateInsteadOfFreezingState()
    {
        var manager = new Manager();
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            manager.EnumerationResult = Failure;
            MustThrowCom(delegate { Read(bucket, 1000); });
            manager.EnumerationResult = 0;
            manager.CountResult = Failure;
            MustThrowCom(delegate { Read(bucket, 1000); });
            manager.CountResult = 0;
            var session = new Session("invalid state", 11);
            manager.Sessions.Add(session);
            Read(bucket, 1000);
            session.StateResult = Failure;
            MustThrowCom(delegate { Read(bucket, 1100); });
        }
    }

    private static void DisposeDoesNotResurrectAfterLateCallback()
    {
        var manager = new Manager();
        var bucket = new EvoCoreAudio.SessionBucket(manager);
        Read(bucket, 1000);
        bucket.Dispose();
        bucket.Dispose();
        Check(manager.Unregistrations == 1, "Dispose must unregister exactly once");
        var late = new Session("late callback", 99);
        bucket.OnSessionCreated(late);
        var refused = false;
        try { Read(bucket, 1100); }
        catch (System.ObjectDisposedException) { refused = true; }
        Check(refused, "Disposed buckets must reject further reads");
        Check(late.Reads == 0, "A disposed callback must never query its player");
    }

    private static void SilentDefaultDeviceChange()
    {
        foreach (var notifications in new bool[] { true, false })
        {
            var devices = new Devices();
            var empty = new Device("old-default", new Manager());
            var routedManager = new Manager();
            routedManager.Sessions.Add(new Session("routed player", 11));
            var routed = new Device("previously-preferred", routedManager);
            var newManager = new Manager();
            newManager.Sessions.Add(new Session("new default player", 22));
            var replacement = new Device("new-default", newManager);
            devices.Default = empty;
            devices.All.Add(empty);
            devices.All.Add(routed);
            devices.All.Add(replacement);
            InjectDevices(devices, notifications);
            try
            {
                var first = EvoCoreAudio.GetSessions(new uint[] { 11 });
                Check(first.Length == 1 && first[0].ProcessId == 11, "Initial routed player missing");
                Check(routed.Apartment == System.Threading.ApartmentState.MTA, "Core Audio work must use MTA");
                devices.Default = replacement;
                // Deliberately send no device callback, as with a silent driver.
                var changed = EvoCoreAudio.GetSessions(new uint[0]);
                Check(changed.Length == 1 && changed[0].ProcessId == 22, "Silent default switch reused old preferred endpoint");
                Check(replacement.Apartment == System.Threading.ApartmentState.MTA, "New endpoint must use the same MTA execution model");
            }
            finally { EvoCoreAudio.Reset(); }
        }
    }

    private static void HotplugRebuildsCachedEndpoint()
    {
        var devices = new Devices();
        var oldManager = new Manager();
        var oldSession = new Session("old endpoint generation", 11);
        oldManager.Sessions.Add(oldSession);
        var endpoint = new Device("reconnected-same-endpoint-id", oldManager);
        devices.Default = endpoint;
        devices.All.Add(endpoint);
        InjectDevices(devices, true);
        try
        {
            Check(EvoCoreAudio.GetSessions(new uint[0])[0].ProcessId == 11, "Initial endpoint missing");
            var readsBeforeReconnect = oldSession.Reads;
            var replacement = new Manager();
            replacement.Sessions.Add(new Session("replacement endpoint generation", 22));
            endpoint.Manager = replacement;
            var events = new EvoCoreAudio.DeviceNotifications();
            events.OnDeviceRemoved(endpoint.Id);
            events.OnDeviceAdded(endpoint.Id);
            var reconnected = EvoCoreAudio.GetSessions(new uint[0]);
            Check(reconnected.Length == 1 && reconnected[0].ProcessId == 22, "Reconnected endpoint kept a stale session manager");
            Check(endpoint.Activations == 2, "Device change must reacquire the endpoint manager");
            Check(oldManager.Unregistrations == 1, "Old device subscription must be detached");
            Check(oldSession.Reads == readsBeforeReconnect, "Reconnection read the old session generation");
        }
        finally { EvoCoreAudio.Reset(); }
    }

    private static int CachedSessionCount(EvoCoreAudio.SessionBucket bucket)
    {
        var controls = (System.Collections.IDictionary)typeof(EvoCoreAudio.SessionBucket)
            .GetField("controls", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic).GetValue(bucket);
        return controls.Count;
    }

    private static void OwnBridgeSessionsAreNotRetained()
    {
        var manager = new Manager();
        var ownPid = (uint)System.Diagnostics.Process.GetCurrentProcess().Id;
        var local = new Session("own local control", ownPid);
        var remote = new Session("own cross-process control", ownPid) { ProcessResult = 0x0888000D };
        manager.Sessions.Add(local);
        manager.Sessions.Add(remote);
        manager.Sessions.Add(new Session("real external player", 11));
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            var result = Read(bucket, 1000);
            Check(result.Count == 1 && result[0].ProcessId == 11, "Bridge-created controls must not be presented as players");
            Check(CachedSessionCount(bucket) == 1, "Own COM controls must be released instead of retaining inactive sessions");
            manager.Listener.OnSessionCreated(new Session("own late callback", ownPid) { ProcessResult = 0x0888000D });
            Read(bucket, 1100);
            Check(CachedSessionCount(bucket) == 1, "Callback-created own sessions must also be released");
            Check(local.StateReads == 0 && remote.StateReads == 0, "Own sessions should not enter repeated state polling");
        }
    }

    private static void IrrelevantSessionsDoNotRepeatStateCalls()
    {
        var manager = new Manager();
        for (uint index = 0; index < 500; index++)
            manager.Sessions.Add(new Session("cross-process " + index, 30000 + index) { ProcessResult = 0x0888000D });
        var player = new Session("actual player", 11);
        manager.Sessions.Add(player);
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Read(bucket, 1000, 11);
            for (var iteration = 1; iteration <= 10; iteration++)
            {
                player.State = iteration % 2 == 0 ? EvoAudioSessionState.Active : EvoAudioSessionState.Inactive;
                player.Peak = iteration / 10.0f;
                var result = Read(bucket, 1000 + iteration * 20, 11);
                Check(result.Count == 1 && result[0].State == player.State && result[0].Peak == player.Peak,
                    "Pause/resume and peak must stay fresh while ignoring unrelated sessions");
            }
            foreach (var session in manager.Sessions)
            {
                if (session == player) continue;
                Check(session.StateReads == 1, "Irrelevant state should only be used for watchdog cleanup");
                Check(session.ProcessReads >= 11, "Ownership changes must still be observed every request");
            }
            Check(player.StateReads == 11, "Actual player state polling was reduced");
        }
    }

    private static void ChangedProcessOwnershipIsImmediate()
    {
        var manager = new Manager();
        var session = new Session("external initially shared session", 11) { ProcessResult = 0x0888000D };
        manager.Sessions.Add(session);
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Check(Read(bucket, 1000, 11).Count == 0, "Ambiguous external ownership must retain previous filtering");
            Check(CachedSessionCount(bucket) == 1, "An external shared session must not be discarded as dead");
            session.ProcessResult = 0;
            Check(Read(bucket, 1100, 11).Count == 1, "A newly attributable player must appear before the watchdog");
            session.State = EvoAudioSessionState.Inactive;
            Check(Read(bucket, 1120, 11)[0].State == EvoAudioSessionState.Inactive, "New owner state must stay fresh");
            session.ProcessResult = Failure;
            Check(Read(bucket, 1140, 11).Count == 0, "A failed process query must not reuse a stale cached owner");
        }
    }

    private static void IrrelevantExpirationStillCleansUp()
    {
        var manager = new Manager();
        var session = new Session("unrelated expired session", 22);
        manager.Sessions.Add(session);
        using (var bucket = new EvoCoreAudio.SessionBucket(manager))
        {
            Read(bucket, 1000, 11);
            session.State = EvoAudioSessionState.Expired;
            Read(bucket, 1100, 11);
            Read(bucket, 2000, 11);
            Check(CachedSessionCount(bucket) == 0, "Watchdog must release an expired session outside the current process filter");
        }
    }

    private sealed class OleObject : IEvoOleObject
    {
        public readonly System.Collections.Generic.List<string> Events = new System.Collections.Generic.List<string>();
        public bool Fail;
        public int SetClientSite(IEvoOleClientSite site)
        {
            Check(site == null, "Dispose must detach the site, never attach another one");
            Events.Add("detach");
            if (Fail) throw new System.Runtime.InteropServices.COMException("Disconnected OLE object");
            return 0;
        }
    }

    private static void RemoteOleLifetimeAlwaysReleases()
    {
        foreach (var failure in new bool[] { false, true })
        {
            var value = new OleObject { Fail = failure };
            try { EvoWmpRemote.DetachAndRelease(value, delegate { value.Events.Add("release"); }); }
            catch (System.Runtime.InteropServices.COMException) { Check(failure, "Unexpected COM failure"); }
            Check(string.Join(",", value.Events) == "detach,release", "OLE release must follow detach, even if detach fails");
        }
    }

    public static System.Collections.Generic.Dictionary<string, string> RunAll()
    {
        var cases = new System.Collections.Generic.Dictionary<string, System.Action> {
            { "fresh playback state and peak", RegistrationAndFreshValues },
            { "new callback-only player survives watchdog", NewSessionCallbackSurvivesIncompleteEnumerator },
            { "lost callback and duplicate session", LostCallbackWatchdogAndDeduplication },
            { "independent process filters", ProcessFiltersDoNotMutateCachedInventory },
            { "expiration and recreated process", ExpiredSessionsAndRecreatedProcess },
            { "notification registration failure", RejectedNotificationsKeepFreshEnumeration },
            { "native errors", NativeErrorsInvalidateInsteadOfFreezingState },
            { "disposal and late callback", DisposeDoesNotResurrectAfterLateCallback },
            { "silent default device switch with or without notifications", SilentDefaultDeviceChange },
            { "hotplug reconnects the same endpoint id", HotplugRebuildsCachedEndpoint },
            { "own bridge sessions are released", OwnBridgeSessionsAreNotRetained },
            { "hundreds of unrelated sessions preserve fresh player state", IrrelevantSessionsDoNotRepeatStateCalls },
            { "shared external ownership becomes attributable immediately", ChangedProcessOwnershipIsImmediate },
            { "irrelevant expired sessions are cleaned up", IrrelevantExpirationStillCleansUp },
            { "WMP OLE detach always releases", RemoteOleLifetimeAlwaysReleases }
        };
        var results = new System.Collections.Generic.Dictionary<string, string>();
        foreach (var item in cases)
        {
            try { item.Value(); results[item.Key] = "pass"; }
            catch (System.Exception error) { results[item.Key] = error.GetType().Name + ": " + error.Message; }
        }
        return results;
    }
}
