public static class NativeVolumeFlyoutTests
{
    private sealed class Fake : EvoNativeVolumeFlyout.IWindowApi
    {
        public int Build = 19045;
        public EvoNativeVolumeFlyout.Window[] Windows = new [] {
            new EvoNativeVolumeFlyout.Window { Handle = new System.IntPtr(42), ProcessId = 7,
                Dpi = 120, Width = 600, Height = 175 }
        };
        public EvoNativeVolumeFlyout.Region Region = new EvoNativeVolumeFlyout.Region();
        public long Marker;
        public int Changes;
        public int NewWidth;
        public int NewHeight;
        public bool RejectChange;
        public bool Throw;
        public int WindowsBuild() { if (Throw) throw new System.Exception("inspection failed"); return Build; }
        public EvoNativeVolumeFlyout.Window[] FindVerifiedWindows() { return Windows; }
        public EvoNativeVolumeFlyout.Region ReadRegion(EvoNativeVolumeFlyout.Window window) { return Region; }
        public long ReadMarker(EvoNativeVolumeFlyout.Window window) { return Marker; }
        public bool ChangeRegion(EvoNativeVolumeFlyout.Window window, EvoNativeVolumeFlyout.Region previous,
            long marker, int width, int height)
        {
            Changes++;
            if (RejectChange) return false;
            NewWidth = width;
            NewHeight = height;
            Marker = width == 0 ? 0 : width * 65536L + height;
            Region = width == 0 ? new EvoNativeVolumeFlyout.Region() : new EvoNativeVolumeFlyout.Region {
                Kind = 2, Right = width, Bottom = height
            };
            return true;
        }
        public void Own(int width, int height)
        {
            Marker = width * 65536L + height;
            Region = new EvoNativeVolumeFlyout.Region { Kind = 2, Right = width, Bottom = height };
        }
    }

    private static void Assert(bool value, string message)
    {
        if (!value) throw new System.Exception(message);
    }

    private sealed class RegionTransaction
    {
        public EvoNativeVolumeFlyout.Region Region = new EvoNativeVolumeFlyout.Region();
        public long Primary, Pending;
        public bool RejectPending, RejectPrimary, RejectRegion, RejectCleanup;
        public int RegionWrites;
        public long ResolvedMarker()
        {
            if (EvoNativeVolumeFlyout.MarkerMatches(Region, Pending)) return Pending;
            return EvoNativeVolumeFlyout.MarkerMatches(Region, Primary) ? Primary : 0;
        }
        public bool Change(int width, int height)
        {
            return EvoNativeVolumeFlyout.ChangeMarkedRegion(ResolvedMarker(), width, height,
                (w, h) => {
                    RegionWrites++;
                    if (RejectRegion) return false;
                    Region = w == 0 ? new EvoNativeVolumeFlyout.Region() : new EvoNativeVolumeFlyout.Region {
                        Kind = 2, Right = w, Bottom = h
                    };
                    return true;
                },
                marker => { if (RejectPrimary) return false; Primary = marker; return true; },
                marker => { if (RejectPending) return false; Pending = marker; return true; },
                () => { if (!RejectCleanup) Primary = 0; },
                () => { if (!RejectCleanup) Pending = 0; });
        }
    }

    private static void TestPhysicalRegionFromDpiUnawareCaller()
    {
        // One invisible, test-owned STATIC window only. The actual flyout, Shell,
        // volume APIs and bridge dispatch are never called by this fixture.
        System.IntPtr previous = SetThreadDpiAwarenessContext(new System.IntPtr(-4));
        Assert(previous != System.IntPtr.Zero, "per-monitor context unavailable");
        System.IntPtr window = System.IntPtr.Zero;
        System.IntPtr region = System.IntPtr.Zero;
        try
        {
            window = CreateWindowEx(0, "STATIC", "DeskThing invisible region fixture", 0x80000000,
                -30000, -30000, 300, 175, System.IntPtr.Zero, System.IntPtr.Zero,
                System.IntPtr.Zero, System.IntPtr.Zero);
            Assert(window != System.IntPtr.Zero, "test-owned window creation failed");
            region = CreateRectRgn(0, 0, 81, 175);
            Assert(region != System.IntPtr.Zero && SetWindowRgn(window, region, false) != 0,
                "test-owned region setup failed");
            region = System.IntPtr.Zero; // Windows owns the region after success.
            SetThreadDpiAwarenessContext(new System.IntPtr(-1));
            System.IntPtr unaware = GetThreadDpiAwarenessContext();
            var type = typeof(EvoNativeVolumeFlyout).GetNestedType("NativeWindowApi",
                System.Reflection.BindingFlags.NonPublic);
            var api = (EvoNativeVolumeFlyout.IWindowApi)System.Activator.CreateInstance(type, true);
            var actual = api.ReadRegion(new EvoNativeVolumeFlyout.Window { Handle = window });
            Assert(actual.Kind == 2 && actual.Right == 81 && actual.Bottom == 175,
                "DPI-unaware caller must read physical 81x175, not virtual 65x140");
            Assert(AreDpiAwarenessContextsEqual(unaware, GetThreadDpiAwarenessContext()),
                "reading the region must restore the caller DPI context");
        }
        finally
        {
            if (region != System.IntPtr.Zero) DeleteObject(region);
            if (window != System.IntPtr.Zero) DestroyWindow(window);
            SetThreadDpiAwarenessContext(previous);
        }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern System.IntPtr GetThreadDpiAwarenessContext();
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool AreDpiAwarenessContextsEqual(System.IntPtr first, System.IntPtr second);
    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    private static extern System.IntPtr CreateWindowEx(uint exStyle, string className, string title, uint style,
        int x, int y, int width, int height, System.IntPtr parent, System.IntPtr menu,
        System.IntPtr instance, System.IntPtr parameter);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool DestroyWindow(System.IntPtr window);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern int SetWindowRgn(System.IntPtr window, System.IntPtr region, bool redraw);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")]
    private static extern System.IntPtr CreateRectRgn(int left, int top, int right, int bottom);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")]
    private static extern bool DeleteObject(System.IntPtr value);

    public static System.Collections.Generic.Dictionary<string, string> RunAll()
    {
        var result = new System.Collections.Generic.Dictionary<string, string>();
        var f = new Fake();
        Assert(EvoNativeVolumeFlyout.TrySet(f, true) && f.NewWidth == 81 && f.NewHeight == 175,
            "125% layout must preserve the actual 81x175 volume column");
        result.Add("native-volume-column-at-125-percent", "pass");

        Assert(EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 1,
            "a repeated volume command must not toggle or reapply the region");
        result.Add("idempotent-repeated-volume", "pass");

        f.Windows[0].Dpi = 144; f.Windows[0].Height = 210;
        Assert(EvoNativeVolumeFlyout.TrySet(f, true) && f.NewWidth == 98 && f.NewHeight == 210,
            "new DPI must replace only our previous region");
        result.Add("dpi-change-recalculates-owned-region", "pass");

        f = new Fake(); f.Own(81, 175);
        Assert(EvoNativeVolumeFlyout.TrySet(f, false) && f.Changes == 1 && f.Region.Kind == 0 && f.Marker == 0,
            "a new helper must be able to restore the marked region without audio");
        result.Add("explicit-full-restores-across-helper-restart", "pass");

        f = new Fake();
        Assert(EvoNativeVolumeFlyout.TrySet(f, false) && f.Changes == 0,
            "full display is already restored when no region exists");
        result.Add("explicit-full-is-idempotent", "pass");

        foreach (int kind in new [] { 1, 2, 3 })
        {
            f = new Fake(); f.Region.Kind = kind; f.Region.Right = 81; f.Region.Bottom = 175;
            Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && !EvoNativeVolumeFlyout.TrySet(f, false) && f.Changes == 0,
                "foreign regions, including an identical rectangle or empty region, must survive");
        }
        result.Add("foreign-empty-rectangle-complex-regions-preserved", "pass");

        f = new Fake(); f.Own(81, 175); f.Region.Right = 82;
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && !EvoNativeVolumeFlyout.TrySet(f, false) && f.Changes == 0,
            "an externally changed region no longer belongs to us");
        result.Add("external-region-change-preserved", "pass");

        f = new Fake(); f.Own(81, 175); f.Region.Left = 1;
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "shifted region must not be overwritten");
        result.Add("shifted-region-preserved", "pass");

        f = new Fake(); f.Own(81, 175); f.Region = new EvoNativeVolumeFlyout.Region();
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "stale marker is not proof of ownership");
        result.Add("stale-marker-rejected", "pass");

        foreach (long badMarker in new [] { -1L, System.Int64.MaxValue, (81L << 16) | 700L })
        {
            f = new Fake(); f.Own(81, 175); f.Marker = badMarker;
            Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "invalid markers must be rejected");
        }
        result.Add("malformed-marker-rejected", "pass");

        foreach (int build in new [] { 0, 18363, 19040, 19046, 22000, 26100 })
        {
            f = new Fake(); f.Build = build;
            Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "unverified Windows layout must be untouched");
        }
        result.Add("unsupported-windows-builds-untouched", "pass");

        foreach (int build in new [] { 19041, 19042, 19043, 19044, 19045 })
        {
            f = new Fake(); f.Build = build;
            Assert(EvoNativeVolumeFlyout.TrySet(f, true), "known Windows 10 build should be eligible");
        }
        result.Add("known-windows10-builds-eligible", "pass");

        f = new Fake(); f.Windows = new EvoNativeVolumeFlyout.Window[0];
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "missing flyout must not be created by input");
        result.Add("missing-window-no-action", "pass");

        f = new Fake(); f.Windows = new [] { f.Windows[0], f.Windows[0] };
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "ambiguous flyouts must not be selected");
        result.Add("ambiguous-window-no-action", "pass");

        foreach (uint dpi in new uint[] { 0, 95, 481 })
        {
            f = new Fake(); f.Windows[0].Dpi = dpi;
            Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "invalid DPI must not clip the volume");
        }
        result.Add("invalid-dpi-rejected", "pass");

        foreach (int height in new [] { 0, 140, 173, 177, 400 })
        {
            f = new Fake(); f.Windows[0].Height = height;
            Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "unrecognized height must be rejected");
        }
        result.Add("unrecognized-height-rejected", "pass");

        foreach (int width in new [] { 0, 80, 1251 })
        {
            f = new Fake(); f.Windows[0].Width = width;
            Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "unrecognized width must be rejected");
        }
        result.Add("unrecognized-width-rejected", "pass");

        f = new Fake(); f.Region.Kind = -1;
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Changes == 0, "inspection failure must preserve the display");
        result.Add("region-inspection-error-preserved", "pass");

        f = new Fake(); f.RejectChange = true;
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true) && f.Marker == 0 && f.Region.Kind == 0,
            "native rejection must not be reported as an applied clip");
        result.Add("native-update-rejection-reported", "pass");

        f = new Fake(); f.Throw = true;
        Assert(!EvoNativeVolumeFlyout.TrySet(f, true), "clipping failure must not escape into volume control");
        result.Add("unexpected-failure-does-not-block-volume", "pass");

        var tx = new RegionTransaction { RejectPending = true };
        Assert(!tx.Change(81, 175) && tx.RegionWrites == 0 && tx.Region.Kind == 0,
            "failed ownership write must occur before any visible mutation");
        result.Add("marker-write-failure-cannot-leave-unowned-clip", "pass");

        tx = new RegionTransaction { RejectPrimary = true };
        Assert(tx.Change(81, 175) && tx.RegionWrites == 1 && tx.ResolvedMarker() == 81 * 65536L + 175,
            "failed marker promotion must retain the pending proof without visible rollback");
        Assert(tx.Change(0, 0) && tx.Region.Kind == 0,
            "full must still undo a clip after failed marker promotion");
        result.Add("failed-promotion-remains-identifiable-and-restorable", "pass");

        tx = new RegionTransaction();
        Assert(tx.Change(81, 175), "initial owned clip setup failed");
        tx.RejectRegion = true;
        Assert(!tx.Change(98, 210) && tx.ResolvedMarker() == 81 * 65536L + 175,
            "rejected DPI update must retain ownership of the existing region");
        result.Add("failed-dpi-region-update-keeps-old-ownership", "pass");

        tx = new RegionTransaction();
        Assert(tx.Change(81, 175), "initial owned clip setup failed");
        tx.RejectRegion = true; tx.RejectCleanup = true;
        Assert(!tx.Change(98, 210) && tx.Pending != 0 && tx.ResolvedMarker() == 81 * 65536L + 175,
            "failed cleanup of a staged marker must not erase the matching previous marker");
        result.Add("failed-update-and-failed-marker-cleanup-remain-restorable", "pass");

        tx = new RegionTransaction { RejectPrimary = true };
        Assert(tx.Change(81, 175), "pending clip setup failed");
        Assert(!tx.Change(98, 210) && tx.RegionWrites == 1 && tx.ResolvedMarker() == 81 * 65536L + 175,
            "failed preservation of previous pending marker must stop before changing it");
        result.Add("pending-only-ownership-survives-next-update-failure", "pass");

        tx = new RegionTransaction();
        Assert(tx.Change(81, 175), "initial owned clip setup failed");
        tx.RejectCleanup = true;
        Assert(tx.Change(0, 0) && tx.Primary != 0 && tx.ResolvedMarker() == 0,
            "a stale property after full must not claim an absent region");
        result.Add("failed-property-cleanup-does-not-claim-full-region", "pass");

        TestPhysicalRegionFromDpiUnawareCaller();
        result.Add("dpi-unaware-region-read-uses-and-restores-physical-context", "pass");
        return result;
    }
}
