//actionengine/gl/shaders/shadowshader.js
class ShadowShader {
    /**
     * Helper functions for GPU-side matrix construction
     * Matches Matrix4.fromQuat() from matrix4.js to ensure correct orientation
     * @returns {string} - GLSL helper functions
     */
    getMatrixConstructionHelpers() {
        return `
    // Convert quaternion to 3x3 rotation matrix
    // Uses the same formula as Matrix4.fromQuat() in the JS math library
    mat3 quaternionToMatrix(vec4 q) {
        float x = q.x, y = q.y, z = q.z, w = q.w;
        float x2 = x + x, y2 = y + y, z2 = z + z;
        float xx = x * x2, xy = x * y2, xz = x * z2;
        float yy = y * y2, yz = y * z2, zz = z * z2;
        float wx = w * x2, wy = w * y2, wz = w * z2;
        
        return mat3(
            1.0 - (yy + zz), xy + wz,       xz - wy,
            xy - wz,       1.0 - (xx + zz), yz + wx,
            xz + wy,       yz - wx,       1.0 - (xx + yy)
        );
    }
    
    // Build full 4x4 model matrix from position, quaternion rotation, scale
    mat4 buildModelMatrix(vec3 position, vec4 rotation, vec3 scale) {
        mat3 rotMatrix = quaternionToMatrix(rotation);
        
        // Apply non-uniform scale by multiplying columns of the rotation matrix
        rotMatrix[0] *= scale.x;
        rotMatrix[1] *= scale.y;
        rotMatrix[2] *= scale.z;
        
        return mat4(
            vec4(rotMatrix[0], 0.0),
            vec4(rotMatrix[1], 0.0),
            vec4(rotMatrix[2], 0.0),
            vec4(position, 1.0)
        );
    }`;
    }

    /**
     * Dedicated vertex shader for directional shadow mapping
     * Supports skeletal animation for animated characters
     */
    getDirectionalShadowVertexShader() {
        return `#version 300 es
        in vec3 aPosition;
        in ivec4 aBoneIndices;
        in vec4 aBoneWeights;
        in vec2 aTexCoord;              // cutouts: the material's base colour alpha decides coverage
        in vec2 aTexCoord1;             // the second UV set, for a base texture placed on it
        in float aMaterial;
        out vec2 vMaskUV;
        out vec2 vMaskUV1;
        flat out float vMaskMat;
        
        uniform mat4 uLightSpaceMatrix;
        uniform vec3 uModelPos;
        uniform vec4 uModelRotation;
        uniform vec3 uModelScale;
        uniform bool uInstanced;      // true only inside an instanced draw; otherwise the uModel* uniforms apply
        uniform int uInstanceBase;     // first instance of this draw inside uInstanceData
        uniform highp sampler2D uInstanceData; // GPU instancing: 2 texels per instance = (pos.xyz, uniform scale), rotation quaternion
        vec4 instFetch(int k) { int t = 2 * (uInstanceBase + gl_InstanceID) + k; return texelFetch(uInstanceData, ivec2(t % 1024, t / 1024), 0); }
        #define MODEL_POS (uInstanced ? instFetch(0).xyz : uModelPos)
        #define MODEL_ROT (uInstanced ? instFetch(1) : uModelRotation)
        #define MODEL_SCALE (uInstanced ? vec3(instFetch(0).w) : uModelScale)

        
        // Bone matrices for skeletal animation (max 256 bones)
        layout(std140) uniform BoneMatrices {
            mat4 matrices[256];
        } boneData;
        
        ${this.getMatrixConstructionHelpers()}
        
        void main() {
            vMaskUV = aTexCoord; vMaskUV1 = aTexCoord1; vMaskMat = aMaterial;
            // Apply skeletal animation if bone weights are present
            vec3 skinnedPosition = aPosition;
            
            float totalWeight = aBoneWeights.x + aBoneWeights.y + aBoneWeights.z + aBoneWeights.w;
            if (totalWeight > 0.001) {
                // Normalize weights in case they don't sum to 1.0
                vec4 normalizedWeights = aBoneWeights / totalWeight;
                
                skinnedPosition = vec3(0.0);
                
                // Apply up to 4 bone influences
                for (int i = 0; i < 4; i++) {
                    mat4 boneMatrix = boneData.matrices[aBoneIndices[i]];
                    skinnedPosition += (boneMatrix * vec4(aPosition, 1.0)).xyz * normalizedWeights[i];
                }
            }
            
            mat4 modelMatrix = buildModelMatrix(MODEL_POS, MODEL_ROT, MODEL_SCALE);
            gl_Position = uLightSpaceMatrix * modelMatrix * vec4(skinnedPosition, 1.0);
        }`;
    }

    /**
     * Vertex shader for the shadow mapping pass
     * This shader simply transforms vertices to light space
     */
    getShadowVertexShader() {
        return `#version 300 es
        in vec3 aPosition;
         
         uniform mat4 uLightSpaceMatrix;
         uniform vec3 uModelPos;
         uniform vec4 uModelRotation;
         uniform vec3 uModelScale;
        uniform bool uInstanced;      // true only inside an instanced draw; otherwise the uModel* uniforms apply
        uniform int uInstanceBase;     // first instance of this draw inside uInstanceData
        uniform highp sampler2D uInstanceData; // GPU instancing: 2 texels per instance = (pos.xyz, uniform scale), rotation quaternion
        vec4 instFetch(int k) { int t = 2 * (uInstanceBase + gl_InstanceID) + k; return texelFetch(uInstanceData, ivec2(t % 1024, t / 1024), 0); }
        #define MODEL_POS (uInstanced ? instFetch(0).xyz : uModelPos)
        #define MODEL_ROT (uInstanced ? instFetch(1) : uModelRotation)
        #define MODEL_SCALE (uInstanced ? vec3(instFetch(0).w) : uModelScale)

         out vec4 vWorldPos; // For omnidirectional shadows
        uniform vec3 uLightPos; // For omnidirectional shadows
        
        ${this.getMatrixConstructionHelpers()}
        
        void main() {
            mat4 modelMatrix = buildModelMatrix(MODEL_POS, MODEL_ROT, MODEL_SCALE);
            vec4 worldPos = modelMatrix * vec4(aPosition, 1.0);
            vWorldPos = worldPos;
            gl_Position = uLightSpaceMatrix * worldPos;
        }`;
    }

    /**
     * Get the vertex shader for omnidirectional shadow mapping
     * Supports skeletal animation for animated characters
     */
    getOmniShadowVertexShader() {
        return `#version 300 es
        in vec3 aPosition;
        in ivec4 aBoneIndices;
        in vec4 aBoneWeights;
        in vec2 aTexCoord;              // cutouts: the material's base colour alpha decides coverage
        in vec2 aTexCoord1;             // the second UV set, for a base texture placed on it
        in float aMaterial;
        out vec2 vMaskUV;
        out vec2 vMaskUV1;
        flat out float vMaskMat;
         
         uniform mat4 uLightSpaceMatrix;
         uniform vec3 uModelPos;
         uniform vec4 uModelRotation;
         uniform vec3 uModelScale;
        uniform bool uInstanced;      // true only inside an instanced draw; otherwise the uModel* uniforms apply
        uniform int uInstanceBase;     // first instance of this draw inside uInstanceData
        uniform highp sampler2D uInstanceData; // GPU instancing: 2 texels per instance = (pos.xyz, uniform scale), rotation quaternion
        vec4 instFetch(int k) { int t = 2 * (uInstanceBase + gl_InstanceID) + k; return texelFetch(uInstanceData, ivec2(t % 1024, t / 1024), 0); }
        #define MODEL_POS (uInstanced ? instFetch(0).xyz : uModelPos)
        #define MODEL_ROT (uInstanced ? instFetch(1) : uModelRotation)
        #define MODEL_SCALE (uInstanced ? vec3(instFetch(0).w) : uModelScale)

         uniform vec3 uLightPos;
         
         // Bone matrices for skeletal animation (max 256 bones)
         layout(std140) uniform BoneMatrices {
             mat4 matrices[256];
         } boneData;
         
         out vec3 vFragPos;
        
        ${this.getMatrixConstructionHelpers()}
        
        void main() {
            vMaskUV = aTexCoord; vMaskUV1 = aTexCoord1; vMaskMat = aMaterial;
            // Apply skeletal animation if bone weights are present
            vec3 skinnedPosition = aPosition;
            
            float totalWeight = aBoneWeights.x + aBoneWeights.y + aBoneWeights.z + aBoneWeights.w;
            if (totalWeight > 0.001) {
                // Normalize weights in case they don't sum to 1.0
                vec4 normalizedWeights = aBoneWeights / totalWeight;
                
                skinnedPosition = vec3(0.0);
                
                // Apply up to 4 bone influences
                for (int i = 0; i < 4; i++) {
                    mat4 boneMatrix = boneData.matrices[aBoneIndices[i]];
                    skinnedPosition += (boneMatrix * vec4(aPosition, 1.0)).xyz * normalizedWeights[i];
                }
            }
            
            mat4 modelMatrix = buildModelMatrix(MODEL_POS, MODEL_ROT, MODEL_SCALE);
            vec4 worldPos = modelMatrix * vec4(skinnedPosition, 1.0);
            vFragPos = worldPos.xyz;
            gl_Position = uLightSpaceMatrix * worldPos;
        }`;
    }

    /**
     * Fragment shader for the shadow mapping pass
     * This shader outputs depth values to the shadow map
     */
    getDirectionalShadowFragmentShader() {
        return `#version 300 es
        precision mediump float;
        
        // Debug uniforms
        uniform bool uDebugShadowMap;
        uniform bool uForceShadowMapTest;
        uniform float uShadowMapSize;
        
        out vec4 fragColor;

        // CUTOUTS: a material with alpha mode MASK leaves its holes out of the shadow (MaterialTable row 5 and 7)
        in vec2 vMaskUV;
        in vec2 vMaskUV1;
        flat in float vMaskMat;
        uniform bool uMasked;               // set per object: its mesh has a MASK material
        uniform highp sampler2D uMaterialPropertiesTexture;
        uniform mediump sampler2DArray uTextureArray;
        vec4 maskRow(int k) { int t = int(vMaskMat + 0.5) * 24 + k; return texelFetch(uMaterialPropertiesTexture, ivec2(t % 1024, t / 1024), 0); }
        void maskDiscard() {
            if (!uMasked) return;
            vec4 m7 = maskRow(7);
            if (int(m7.r + 0.5) != 1) return;
            float layer = maskRow(5).r;
            vec4 t0 = maskRow(9), t1 = maskRow(10);   // the base texture's UV set and placement
            vec2 src = t0.w > 0.5 ? vMaskUV1 : vMaskUV;
            vec2 uv = vec2(dot(t0.xy, src) + t0.z, dot(t1.xy, src) + t1.z);
            if (layer >= 0.0 && texture(uTextureArray, vec3(uv, layer)).a < m7.g) discard;
        }
        
        void main() {
            maskDiscard();
            // DIRECTIONAL ONLY: Direct depth from gl_FragCoord.z
            float depth = gl_FragCoord.z;
            
            // Apply forcing if in test mode
            if (uForceShadowMapTest) {
                vec2 center = vec2(0.5, 0.5);
                vec2 normalizedCoord = gl_FragCoord.xy / uShadowMapSize;
                
                float testSize = 256.0 / uShadowMapSize;
                if (abs(normalizedCoord.x - center.x) < testSize && 
                    abs(normalizedCoord.y - center.y) < testSize) {
                    depth = 0.5; // Force a mid-range depth value in test area
                }
            }
            
            // Pack depth into RGBA (manual encoding for better precision)
            const vec4 bitShift = vec4(1.0, 256.0, 256.0*256.0, 256.0*256.0*256.0);
            const vec4 bitMask = vec4(1.0/256.0, 1.0/256.0, 1.0/256.0, 0.0);
            vec4 encodedDepth = fract(depth * bitShift);
            encodedDepth -= encodedDepth.gbaa * bitMask;
            
            fragColor = encodedDepth;
        }`;
    }

    getShadowFragmentShader() {
        return `#version 300 es
        precision mediump float;
        
        // Debug uniforms
        uniform bool uDebugShadowMap;
        uniform bool uForceShadowMapTest;
        uniform float uShadowMapSize;  // New uniform for shadow map size
        
        // For omnidirectional shadows
        in vec4 vWorldPos;
        uniform vec3 uLightPos;
        uniform float uFarPlane;
        
        out vec4 fragColor;
        
        void main() {
    // For omnidirectional shadows, compute distance from light to fragment
    vec3 fragToLight = vWorldPos.xyz - uLightPos;
    float lightDistance = length(fragToLight);
    
    // Normalize to [0,1] range based on far plane
    float depth = lightDistance / uFarPlane;
    
    // Apply forcing if in test mode
    if (uForceShadowMapTest) {
        vec2 center = vec2(0.5, 0.5);
        vec2 normalizedCoord = gl_FragCoord.xy / uShadowMapSize;
        
        float testSize = 256.0 / uShadowMapSize;
        if (abs(normalizedCoord.x - center.x) < testSize && 
            abs(normalizedCoord.y - center.y) < testSize) {
            depth = 0.5; // Force a mid-range depth value in test area
        }
    }
    
    // Pack depth into RGBA (manual encoding for better precision)
    const vec4 bitShift = vec4(1.0, 256.0, 256.0*256.0, 256.0*256.0*256.0);
    const vec4 bitMask = vec4(1.0/256.0, 1.0/256.0, 1.0/256.0, 0.0);
    vec4 encodedDepth = fract(depth * bitShift);
    encodedDepth -= encodedDepth.gbaa * bitMask;
    
    fragColor = encodedDepth;
}`;
    }

    /**
     * Fragment shader specifically for omnidirectional shadow mapping
     * Optimized for point lights with cubemap shadows
     */
    getOmniShadowFragmentShader() {
        return `#version 300 es
         precision highp float;

         in vec3 vFragPos;
         uniform vec3 uLightPos;
         uniform float uFarPlane;

        // CUTOUTS: a material with alpha mode MASK leaves its holes out of the shadow (MaterialTable row 5 and 7)
        in vec2 vMaskUV;
        in vec2 vMaskUV1;
        flat in float vMaskMat;
        uniform bool uMasked;               // set per object: its mesh has a MASK material
        uniform highp sampler2D uMaterialPropertiesTexture;
        uniform mediump sampler2DArray uTextureArray;
        vec4 maskRow(int k) { int t = int(vMaskMat + 0.5) * 24 + k; return texelFetch(uMaterialPropertiesTexture, ivec2(t % 1024, t / 1024), 0); }
        void maskDiscard() {
            if (!uMasked) return;
            vec4 m7 = maskRow(7);
            if (int(m7.r + 0.5) != 1) return;
            float layer = maskRow(5).r;
            vec4 t0 = maskRow(9), t1 = maskRow(10);   // the base texture's UV set and placement
            vec2 src = t0.w > 0.5 ? vMaskUV1 : vMaskUV;
            vec2 uv = vec2(dot(t0.xy, src) + t0.z, dot(t1.xy, src) + t1.z);
            if (layer >= 0.0 && texture(uTextureArray, vec3(uv, layer)).a < m7.g) discard;
        }

         void main() {
             maskDiscard();
             // Get distance between fragment and light source
             float lightDistance = length(vFragPos - uLightPos);

             // Normalize to [0,1] range by dividing by far plane
             // gl_FragDepth is automatically written for depth textures
             gl_FragDepth = lightDistance / uFarPlane;
         }`;
    }
}

// Shadow rendering has two DISTINCT, CONCURRENTLY-USED techniques (a scene can have both a
// directional light and point lights casting shadows in the same frame), so each gets its own
// ShaderRegistry namespace - not one shared "shadow" namespace, and not folded into the
// object/line/sprite/water/particle "one active variant" pattern, which assumes a single choice
// governs everything drawn that frame. getShadowVertexShader/getShadowFragmentShader (the
// single-map variant) have no current caller in the engine, so they're left unregistered for now.
ShaderRegistry.for('shadow-directional').register('default', {
    getVertexShader: ShadowShader.prototype.getDirectionalShadowVertexShader,
    getFragmentShader: ShadowShader.prototype.getDirectionalShadowFragmentShader
});
ShaderRegistry.for('shadow-omni').register('default', {
    getVertexShader: ShadowShader.prototype.getOmniShadowVertexShader,
    getFragmentShader: ShadowShader.prototype.getOmniShadowFragmentShader
});
