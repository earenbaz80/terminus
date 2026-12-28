# Instalador Windows sin firma (decisión permanente)

Terminus se distribuye **sin firma Authenticode de forma permanente**. No es una carencia pendiente ni una configuración sin terminar: el proyecto decidió no firmar el instalador y no va a cambiar esa decisión.

## Qué implica

- No se adquieren certificados de firma de código.
- No se usan servicios de firma (CA en la nube, HSM, firma gestionada ni tiendas que refirmen el binario).
- No se configuran los secretos `WINDOWS_CERTIFICATE_BASE64` ni `WINDOWS_CERTIFICATE_PASSWORD`.
- El workflow de CI conserva el código heredado de firma, pero queda inerte: sin esos secretos, electron-builder genera el instalador sin firmar y el paso de verificación de firma no se ejecuta.
- No hay pasos pendientes de firma en el plan.

## Costo del plan de madurez

Todo el plan de madurez de Terminus se hace con **costo $0**: no incluye auditoría paga, VM alquilada, certificados ni servicios de firma. Las mejoras de cobertura, el runner autoalojado en un equipo propio, la revisión de seguridad interna y las vías gratuitas de revisión externa se sostienen solo con trabajo propio y recursos sin costo. La firma del instalador queda descartada de forma permanente.

## Consecuencias para el usuario

Windows SmartScreen puede advertir al ejecutar el instalador y el archivo figura como `NotSigned`. Es el comportamiento esperado. El proyecto no promete que SmartScreen deje de advertir.

La verificación se hace con los hashes publicados: cada release publica `SHA256SUMS.txt` con el SHA-256 del instalador. Descarga el instalador y `SHA256SUMS.txt` de la misma release y comprueba el hash con:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath 'C:\ruta\Terminus.Setup.0.3.1.exe'
Get-AuthenticodeSignature -LiteralPath 'C:\ruta\Terminus.Setup.0.3.1.exe'
```

El hash debe coincidir con el publicado y el estado de Authenticode debe ser `NotSigned`. También se puede comprobar desde las propiedades del `.exe`: no habrá pestaña de firmas digitales.

## Releases

Cada release debe publicar `SHA256SUMS.txt` y decir explícitamente en sus notas que el binario no está firmado (`NotSigned`). No se debe presentar un instalador como firmado ni pedir a los usuarios que instalen un certificado raíz propio.

La release `v0.2.2` se generó sin certificado y su instalador figura como `NotSigned`; todas las releases posteriores siguen la misma regla.
