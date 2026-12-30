"""Tests installer edits/lease only; no claim to compile a mock Warpfield."""
import tempfile,unittest,subprocess,tomllib
from pathlib import Path
from apply_overlay import ROOT, prepare

class OverlayTest(unittest.TestCase):
    def test_exact_head_and_dry_run(self):
        with tempfile.TemporaryDirectory() as d:
            repo=Path(d).resolve()
            files={
                'Cargo.toml':'[workspace]\nmembers = [\n  "crates/warp-core",\n  "crates/warp-wasm",\n]\nresolver = "3"\n',
                'crates/warp-wasm/Cargo.toml':'[package]\nname="warp-wasm"\nversion="0.1.0"\n[dependencies]\nwarp-core={path="../warp-core"}\n',
                'crates/warp-wasm/src/lib.rs':'// Fixture anchors only\npub use counterfactual::*;\npub fn input_command() {}\n',
                'crates/warp-wasm/src/counterfactual.rs':'pub fn goal_control() {}\n',
                'crates/warp-core/src/lib.rs':'pub fn predict_pose() {}\n',
            }
            for k,v in files.items():
                p=repo/k;p.parent.mkdir(parents=True,exist_ok=True);p.write_text(v)
            def git(*args):return subprocess.check_output(['git','-C',str(repo),*args],stderr=subprocess.DEVNULL,text=True).strip()
            git('init','-q');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','installer fixture')
            head=git('rev-parse','HEAD')
            dest,changes=prepare(repo,head)
            self.assertFalse(dest.exists());self.assertEqual(git('status','--porcelain'),'')
            self.assertIn('crates/warp-atlas',tomllib.loads(changes[repo/'Cargo.toml'])['workspace']['members'])
            self.assertEqual(tomllib.loads(changes[repo/'crates/warp-wasm/Cargo.toml'])['dependencies']['warp-atlas']['path'],'../warp-atlas')
            self.assertIn('mod atlas_binding;',changes[repo/'crates/warp-wasm/src/lib.rs'])
            self.assertEqual(changes[repo/'crates/warp-wasm/src/atlas_binding.rs'],
                             (ROOT/'integration/atlas_binding.rs').read_text())
            self.assertTrue((ROOT/'crates/warp-atlas/Cargo.toml').is_file())
            with self.assertRaisesRegex(ValueError,'HEAD differs'):prepare(repo,'0'*40)
            (repo/'dirty.txt').write_text('must not modify')
            with self.assertRaisesRegex(ValueError,'clean'):prepare(repo,head)
if __name__=='__main__':unittest.main()
