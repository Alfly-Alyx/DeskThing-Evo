import { SETTING_TYPES, SettingsFile } from '@deskthing/types'

interface SettingsFileProps {
  setting: SettingsFile & { type: SETTING_TYPES.FILE }
  handleSettingChange: (value: File | null) => void
  className?: string
}

export const SettingsFileComponent: React.FC<SettingsFileProps> = ({
  setting,
  handleSettingChange,
  className
}) => (
  <label className={`flex flex-col gap-2 ${className || ''}`}>
    <span>{setting.label}</span>
    {setting.description && <span className="text-sm text-zinc-400">{setting.description}</span>}
    <input
      type="file"
      className="rounded border border-zinc-600 bg-zinc-900 p-2"
      onChange={(event) => handleSettingChange(event.target.files?.[0] || null)}
    />
  </label>
)
