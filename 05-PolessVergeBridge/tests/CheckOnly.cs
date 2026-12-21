// A safe entry point for CI. The real Main methods are compiled but never called.
internal static class CheckOnly {
    public static int Main() { return 64; }
}
