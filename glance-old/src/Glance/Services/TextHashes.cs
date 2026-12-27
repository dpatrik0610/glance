using System.Security.Cryptography;
using System.Text;
using Org.BouncyCastle.Security;

namespace Glance.Services;

public static class TextHashes
{
    public record Digest(string Algorithm, string Value);

    public static Digest[] Compute(string text)
    {
        var input = Encoding.UTF8.GetBytes(text);
        try
        {
            var sha1 = SHA1.HashData(input);
            return
            [
                Hex("SHA-256", SHA256.HashData(input)),
                Hex("SHA-384", SHA384.HashData(input)),
                Hex("SHA-512", SHA512.HashData(input)),
                Hex("SHA3-256", DigestUtilities.CalculateDigest("SHA3-256", input)),
                Hex("SHA3-384", DigestUtilities.CalculateDigest("SHA3-384", input)),
                Hex("SHA3-512", DigestUtilities.CalculateDigest("SHA3-512", input)),
                Hex("BLAKE2b-512", DigestUtilities.CalculateDigest("BLAKE2B-512", input)),
                Hex("BLAKE3-256", DigestUtilities.CalculateDigest("BLAKE3-256", input)),
                Hex("SHA-1 (legacy)", sha1),
                Hex("MD5 (legacy)", MD5.HashData(input)),
                new("MySQL 5 PASSWORD (legacy)", input.Length == 0 ? "" : "*" + Convert.ToHexString(SHA1.HashData(sha1))),
            ];
        }
        finally { CryptographicOperations.ZeroMemory(input); }
    }

    static Digest Hex(string algorithm, byte[] digest) => new(algorithm, Convert.ToHexStringLower(digest));
}
