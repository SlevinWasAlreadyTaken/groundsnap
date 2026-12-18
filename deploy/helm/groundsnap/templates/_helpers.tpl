{{- define "groundsnap.name" -}}{{ .Release.Name }}{{- end }}

{{- define "groundsnap.labels" -}}
app.kubernetes.io/name: groundsnap
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "groundsnap.selector" -}}
app.kubernetes.io/name: groundsnap
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* The Server document's spec, from .Values.config. */}}
{{- define "groundsnap.serverSpec" -}}
{{- $spec := dict -}}
{{- range .Values.config }}{{ if eq .kind "Server" }}{{ $spec = .spec }}{{ end }}{{ end -}}
{{- toYaml $spec -}}
{{- end }}

{{- define "groundsnap.port" -}}
{{- $spec := include "groundsnap.serverSpec" . | fromYaml -}}
{{- $spec.port | default 8080 -}}
{{- end }}

{{- define "groundsnap.networkPort" -}}
{{- $spec := include "groundsnap.serverSpec" . | fromYaml -}}
{{- if $spec.network }}{{ $spec.network.listener.port }}{{ end -}}
{{- end }}
