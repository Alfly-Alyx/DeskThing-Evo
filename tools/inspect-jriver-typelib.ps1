$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class JRiverTypeLibraryInspector
{
    private enum RegKind { Default = 0, Register = 1, None = 2 }

    [DllImport("oleaut32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void LoadTypeLibEx(
        string file,
        RegKind regKind,
        out ITypeLib typeLibrary);

    public static string Dump(string path)
    {
        ITypeLib library;
        LoadTypeLibEx(path, RegKind.None, out library);
        var output = new System.Text.StringBuilder();
        var typeCount = library.GetTypeInfoCount();
        for (var typeIndex = 0; typeIndex < typeCount; typeIndex++)
        {
            string name;
            string documentation;
            int helpContext;
            string helpFile;
            library.GetDocumentation(typeIndex, out name, out documentation, out helpContext, out helpFile);
            ITypeInfo typeInfo;
            library.GetTypeInfo(typeIndex, out typeInfo);
            IntPtr typeAttributePointer;
            typeInfo.GetTypeAttr(out typeAttributePointer);
            try
            {
                var attribute = (System.Runtime.InteropServices.ComTypes.TYPEATTR)Marshal.PtrToStructure(
                    typeAttributePointer,
                    typeof(System.Runtime.InteropServices.ComTypes.TYPEATTR));
                output.AppendLine(String.Format("TYPE {0} {1} {2}", attribute.typekind, name, attribute.guid));
                for (var variableIndex = 0; variableIndex < attribute.cVars; variableIndex++)
                {
                    IntPtr variablePointer;
                    typeInfo.GetVarDesc(variableIndex, out variablePointer);
                    try
                    {
                        var variable = (System.Runtime.InteropServices.ComTypes.VARDESC)Marshal.PtrToStructure(
                            variablePointer,
                            typeof(System.Runtime.InteropServices.ComTypes.VARDESC));
                        var names = new string[1];
                        int nameCount;
                        typeInfo.GetNames(variable.memid, names, names.Length, out nameCount);
                        output.AppendLine(String.Format(
                            "  VAR {0} {1} {2}",
                            variable.varkind,
                            variable.memid,
                            nameCount > 0 ? names[0] : ""));
                    }
                    finally
                    {
                        typeInfo.ReleaseVarDesc(variablePointer);
                    }
                }
                for (var functionIndex = 0; functionIndex < attribute.cFuncs; functionIndex++)
                {
                    IntPtr functionPointer;
                    typeInfo.GetFuncDesc(functionIndex, out functionPointer);
                    try
                    {
                        var function = (System.Runtime.InteropServices.ComTypes.FUNCDESC)Marshal.PtrToStructure(
                            functionPointer,
                            typeof(System.Runtime.InteropServices.ComTypes.FUNCDESC));
                        var names = new string[Math.Max(1, function.cParams + 1)];
                        int nameCount;
                        typeInfo.GetNames(function.memid, names, names.Length, out nameCount);
                        output.Append("  ");
                        output.Append(function.invkind);
                        output.Append(" ");
                        output.Append(function.memid);
                        output.Append(" ");
                        for (var nameIndex = 0; nameIndex < nameCount; nameIndex++)
                        {
                            if (nameIndex > 0) output.Append(", ");
                            output.Append(names[nameIndex]);
                        }
                        output.AppendLine();
                    }
                    finally
                    {
                        typeInfo.ReleaseFuncDesc(functionPointer);
                    }
                }
            }
            finally
            {
                typeInfo.ReleaseTypeAttr(typeAttributePointer);
                Marshal.ReleaseComObject(typeInfo);
            }
        }
        Marshal.ReleaseComObject(library);
        return output.ToString();
    }
}
'@

[JRiverTypeLibraryInspector]::Dump(
  'C:\Program Files\J River\Media Center 33\Media Center 33.tlb'
)
